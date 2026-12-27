import crypto from 'node:crypto';

export const MIN_DRAW_CAPACITY = 12; // 6 on-pitch (1 GK + 5 outfield) per team; substitute is optional
export const MAX_MATCH_PLAYERS = 14; // 6 on-pitch + 1 optional substitute per team

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function performRandomDraw(db, bus, matchId, { force = false, requiredCount = MIN_DRAW_CAPACITY } = {}) {
  const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(Number(matchId));
  if (!match) {
    return { ok: false, status: 404, error: 'MATCH_NOT_FOUND', message_ar: 'المباراة غير موجودة.', message_en: 'Match not found.' };
  }
  if (match.status !== 'upcoming') {
    return {
      ok: false,
      status: 400,
      error: 'MATCH_NOT_UPCOMING',
      message_ar: 'لا يمكن إجراء القرعة لمباراة منتهية.',
      message_en: 'Cannot draw teams for a completed match.'
    };
  }
  if (!force && match.draw_json) {
    return { ok: false, status: 409, error: 'ALREADY_DRAWN', message_ar: 'تم إجراء القرعة مسبقاً.', message_en: 'Teams have already been drawn.' };
  }

  // Prefer direct users.player_id FK; fall back to Arabic name match for legacy accounts
  const attendees = db.prepare(`
    SELECT
      u.id AS user_id,
      u.username,
      u.full_name_ar,
      u.full_name_en,
      u.team_id,
      u.avatar_filename,
      COALESCE(p_id.position, p_name.position) AS position,
      COALESCE(p_id.jersey_number, p_name.jersey_number) AS jersey_number
    FROM match_attendance a
    JOIN users u ON u.id = a.user_id
    LEFT JOIN players p_id ON p_id.id = u.player_id
    LEFT JOIN players p_name ON u.player_id IS NULL AND p_name.full_name_ar = u.full_name_ar
    WHERE a.match_id = ? AND a.status = 'attending'
    GROUP BY u.id
    ORDER BY a.updated_at ASC
  `).all(match.id);

  if (!force && attendees.length < requiredCount) {
    return {
      ok: false,
      status: 400,
      error: 'NOT_ENOUGH_PLAYERS',
      message_ar: `العدد غير مكتمل بعد (${attendees.length}/${requiredCount}).`,
      message_en: `Attendance is not full yet (${attendees.length}/${requiredCount}).`
    };
  }

  if (attendees.length < 2) {
    return {
      ok: false,
      status: 400,
      error: 'NOT_ENOUGH_PLAYERS',
      message_ar: 'يجب تأكيد حضور لاعبين اثنين على الأقل لإجراء التوزيع العشوائي.',
      message_en: 'At least 2 confirmed attending players are required for a random draw.'
    };
  }

  const formatEntry = (row) => ({
    user_id: row.user_id,
    full_name_ar: row.full_name_ar,
    full_name_en: row.full_name_en,
    position: row.position || 'MID',
    jersey_number: row.jersey_number || null,
    avatar_url: row.avatar_filename ? `/api/uploads/avatars/${row.avatar_filename}` : null
  });

  // Fair random split: balance GKs first so each side gets a keeper when possible
  const gks = shuffle(attendees.filter((p) => p.position === 'GK'));
  const outfield = shuffle(attendees.filter((p) => p.position !== 'GK'));
  const ordered = [...gks, ...outfield];

  const homeSquad = [];
  const awaySquad = [];
  ordered.forEach((p, idx) => {
    if (idx % 2 === 0) homeSquad.push(formatEntry(p));
    else awaySquad.push(formatEntry(p));
  });

  const homeTeam = db.prepare('SELECT * FROM teams WHERE id = ?').get(match.home_team_id);
  const awayTeam = db.prepare('SELECT * FROM teams WHERE id = ?').get(match.away_team_id);
  const drawAt = new Date().toISOString();
  const drawData = {
    drawn_at: drawAt,
    automatic: !force,
    total_players: ordered.length,
    home: homeSquad,
    away: awaySquad
  };

  const posAr = { GK: 'حارس مرمى', DEF: 'مدافع', MID: 'وسط', FWD: 'مهاجم' };
  const posEn = { GK: 'Goalkeeper', DEF: 'Defender', MID: 'Midfielder', FWD: 'Forward' };

  const title_ar = `🎲 تم التوزيع العشوائي للفريقين: ${homeTeam?.name_ar || ''} ضد ${awayTeam?.name_ar || ''}`;
  const title_en = `🎲 Random team draw ready: ${homeTeam?.name_en || ''} vs ${awayTeam?.name_en || ''}`;
  const homeNamesAr = homeSquad.map((p) => p.full_name_ar.replace(/\s*\((مدير النظام|مدرب|لاعب)\)\s*$/, '')).join('، ');
  const awayNamesAr = awaySquad.map((p) => p.full_name_ar.replace(/\s*\((مدير النظام|مدرب|لاعب)\)\s*$/, '')).join('، ');
  const body_ar = `${homeTeam?.name_ar || 'الفريق 1'} (${homeSquad.length}): ${homeNamesAr}\n${awayTeam?.name_ar || 'الفريق 2'} (${awaySquad.length}): ${awayNamesAr}`;
  const body_en = `${homeTeam?.name_en || 'Team 1'} (${homeSquad.length}) vs ${awayTeam?.name_en || 'Team 2'} (${awaySquad.length}) — random squad draw completed.`;

  const assignmentByUser = new Map();
  for (const p of homeSquad) assignmentByUser.set(p.user_id, { team: homeTeam, position: p.position });
  for (const p of awaySquad) assignmentByUser.set(p.user_id, { team: awayTeam, position: p.position });

  const notifIds = [];
  db.exec('BEGIN;');
  try {
    db.prepare('UPDATE matches SET draw_json = ?, draw_at = ? WHERE id = ?').run(
      JSON.stringify(drawData),
      drawAt,
      match.id
    );

    const annId = Number(
      db.prepare(`
        INSERT INTO announcements (team_id, title_ar, title_en, body_ar, body_en, author_name_ar, author_name_en)
        VALUES (NULL, ?, ?, ?, ?, 'النظام التلقائي', 'System Auto-Draw')
      `).run(title_ar, title_en, body_ar, body_en).lastInsertRowid
    );

    const ins = db.prepare(`
      INSERT INTO notifications (user_id, type, match_id, team_id, announcement_id, title_ar, title_en, body_ar, body_en)
      VALUES (?, 'match_draw', ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const u of db.prepare('SELECT id FROM users').all()) {
      const assigned = assignmentByUser.get(u.id);
      if (assigned?.team) {
        const pTitleAr = `🎲 تم وضعك في ${assigned.team.name_ar}`;
        const pTitleEn = `🎲 You were drawn to ${assigned.team.name_en}`;
        const pBodyAr = `مركزك في التشكيلة: ${posAr[assigned.position] || 'لاعب'}. بالتوفيق في المباراة!`;
        const pBodyEn = `Your position: ${posEn[assigned.position] || 'Player'}. Good luck!`;
        notifIds.push(Number(ins.run(u.id, match.id, assigned.team.id, annId, pTitleAr, pTitleEn, pBodyAr, pBodyEn).lastInsertRowid));
      } else {
        notifIds.push(Number(ins.run(u.id, match.id, null, annId, title_ar, title_en, body_ar, body_en).lastInsertRowid));
      }
    }
    db.exec('COMMIT;');
  } catch (e) {
    db.exec('ROLLBACK;');
    throw e;
  }

  for (const id of notifIds) {
    const n = db.prepare('SELECT * FROM notifications WHERE id = ?').get(id);
    if (n) bus?.emit('event', { type: 'notification', notification: n });
  }
  bus?.emit('event', { type: 'match_draw', match_id: match.id, draw: drawData });
  bus?.emit('event', { type: 'announcement' });

  return {
    ok: true,
    draw: drawData,
    message_ar: `تم توزيع ${ordered.length} لاعباً على الفريقين عشوائياً وإشعار الجميع 🎲`,
    message_en: `Randomly drew ${ordered.length} players into two balanced teams and notified everyone.`
  };
}
