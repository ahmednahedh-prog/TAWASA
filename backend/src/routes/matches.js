import { Router } from 'express';
import { authenticate, requireRoles } from '../auth.js';
import { formatTeam } from './teams.js';
import { optionalUser } from '../utils/currentUser.js';
import { performRandomDraw } from '../utils/teamDraw.js';

const err = (res, status, error, ar, en) => res.status(status).json({ error, message_ar: ar, message_en: en });
const EMPTY_STATS = {
  possessionHome: 0, possessionAway: 0, shotsHome: 0, shotsAway: 0, shotsOnTargetHome: 0, shotsOnTargetAway: 0,
  cornersHome: 0, cornersAway: 0, foulsHome: 0, foulsAway: 0, yellowCardsHome: 0, yellowCardsAway: 0,
  mvpAr: 'يُحدد بعد المباراة', mvpEn: 'TBD after match'
};

export function createMatchesRouter(db, bus) {
  const router = Router();

  function attendanceSummary(matchId, user) {
    const rows = db.prepare('SELECT status, COUNT(*) AS cnt FROM match_attendance WHERE match_id = ? GROUP BY status').all(matchId);
    const counts = { attending: 0, not_attending: 0 };
    for (const r of rows) counts[r.status] = r.cnt;
    const { cnt: total } = db.prepare('SELECT COUNT(*) AS cnt FROM users').get();
    const mine = user
      ? db.prepare('SELECT status FROM match_attendance WHERE match_id = ? AND user_id = ?').get(matchId, user.id)?.status ?? null
      : null;
    return { ...counts, no_response: Math.max(0, total - counts.attending - counts.not_attending), total, my_status: mine };
  }

  function enrichMatch(match, user) {
    const homeRaw = db.prepare('SELECT * FROM teams WHERE id = ?').get(match.home_team_id);
    const awayRaw = db.prepare('SELECT * FROM teams WHERE id = ?').get(match.away_team_id);
    const hasCoords = match.venue_lat !== null && match.venue_lat !== undefined && match.venue_lng !== null && match.venue_lng !== undefined;
    const map_url =
      match.venue_map_url ||
      (hasCoords ? `https://www.google.com/maps?q=${match.venue_lat},${match.venue_lng}` : null);
    return {
      ...match,
      map_url,
      draw: match.draw_json ? JSON.parse(match.draw_json) : null,
      stats: match.stats_json ? JSON.parse(match.stats_json) : null,
      home_team: homeRaw ? formatTeam(db, homeRaw) : null,
      away_team: awayRaw ? formatTeam(db, awayRaw) : null,
      attendance: attendanceSummary(match.id, user)
    };
  }

  router.get('/matches', (req, res) => {
    const user = optionalUser(db, req);
    const rows = db.prepare('SELECT * FROM matches ORDER BY match_date DESC').all();
    res.json({ matches: rows.map((m) => enrichMatch(m, user)) });
  });

  router.get('/matches/:id', (req, res) => {
    const user = optionalUser(db, req);
    const row = db.prepare('SELECT * FROM matches WHERE id = ?').get(Number(req.params.id));
    if (!row) return err(res, 404, 'MATCH_NOT_FOUND', 'المباراة غير موجودة.', 'Match not found.');
    const lineup = (teamId) =>
      db.prepare('SELECT * FROM players WHERE team_id = ? AND status = ? ORDER BY jersey_number ASC').all(teamId, 'active');

    // Full attendance list is visible to signed-in users only
    const responses = user
      ? db.prepare(`
          SELECT a.status, a.updated_at, u.id AS user_id, u.full_name_ar, u.full_name_en, u.role, u.team_id, u.avatar_filename,
                 COALESCE(p_id.position, p_name.position) AS position,
                 COALESCE(p_id.jersey_number, p_name.jersey_number) AS jersey_number
          FROM match_attendance a
          JOIN users u ON u.id = a.user_id
          LEFT JOIN players p_id ON p_id.id = u.player_id
          LEFT JOIN players p_name ON u.player_id IS NULL AND p_name.full_name_ar = u.full_name_ar
          WHERE a.match_id = ?
          GROUP BY u.id
          ORDER BY a.updated_at DESC
        `).all(row.id).map((r) => ({
          ...r,
          avatar_url: r.avatar_filename ? `/api/uploads/avatars/${r.avatar_filename}` : null
        }))
      : [];

    res.json({
      match: enrichMatch(row, user),
      lineups: { home: lineup(row.home_team_id), away: lineup(row.away_team_id) },
      attendance_list: responses
    });
  });

  // Admin creates a match -> every subscriber gets a notification
  router.post('/matches', authenticate, requireRoles(['admin']), (req, res) => {
    const {
      home_team_id,
      away_team_id,
      match_date,
      venue_ar,
      venue_en,
      venue_lat,
      venue_lng,
      venue_map_url,
      notes_ar = '',
      notes_en = ''
    } = req.body || {};
    const homeId = Number(home_team_id);
    const awayId = Number(away_team_id);
    const home = db.prepare('SELECT * FROM teams WHERE id = ?').get(homeId);
    const away = db.prepare('SELECT * FROM teams WHERE id = ?').get(awayId);
    if (!home || !away) return err(res, 400, 'VALIDATION_ERROR', 'يرجى اختيار الفريقين.', 'Both teams are required.');
    if (homeId === awayId) return err(res, 400, 'SAME_TEAM', 'لا يمكن أن يلعب الفريق ضد نفسه.', 'A team cannot play against itself.');

    const when = new Date(String(match_date || ''));
    if (!match_date || Number.isNaN(when.getTime())) {
      return err(res, 400, 'VALIDATION_ERROR', 'موعد المباراة غير صالح.', 'Invalid match date/time.');
    }
    if (when.getTime() <= Date.now()) {
      return err(res, 400, 'DATE_IN_PAST', 'يجب أن يكون موعد المباراة في المستقبل.', 'Match date must be in the future.');
    }
    const vAr = String(venue_ar || '').trim();
    const vEn = String(venue_en || '').trim() || vAr;
    if (!vAr) return err(res, 400, 'VALIDATION_ERROR', 'يرجى إدخال اسم الملعب.', 'Venue name is required.');

    let lat = null;
    let lng = null;
    if (venue_lat !== undefined && venue_lat !== null && venue_lat !== '' &&
        venue_lng !== undefined && venue_lng !== null && venue_lng !== '') {
      lat = Number(venue_lat);
      lng = Number(venue_lng);
      if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
        return err(res, 400, 'INVALID_COORDS', 'إحداثيات موقع الملعب غير صالحة.', 'Invalid map coordinates.');
      }
    }

    let cleanMapUrl = String(venue_map_url || '').trim();
    if (cleanMapUrl) {
      if (!/^https?:\/\//i.test(cleanMapUrl) || cleanMapUrl.length > 500) {
        return err(res, 400, 'INVALID_MAP_URL', 'رابط الخريطة يجب أن يبدأ بـ https:// أو http://.', 'Map link must start with https:// or http://.');
      }
    } else if (lat !== null && lng !== null) {
      cleanMapUrl = `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
    } else {
      cleanMapUrl = null;
    }

    const dateStr = String(match_date).slice(0, 16) + ':00';
    const nAr = String(notes_ar).trim().slice(0, 500);
    const nEn = (String(notes_en).trim() || nAr).slice(0, 500);

    db.exec('BEGIN;');
    let matchId;
    let recipients;
    try {
      matchId = Number(
        db.prepare(`
          INSERT INTO matches (
            home_team_id, away_team_id, match_date, venue_ar, venue_en,
            venue_lat, venue_lng, venue_map_url,
            status, home_score, away_score, stats_json, report_ar, report_en
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'upcoming', NULL, NULL, ?, ?, ?)
        `).run(
          homeId, awayId, dateStr, vAr, vEn,
          lat, lng, cleanMapUrl,
          JSON.stringify(EMPTY_STATS),
          nAr || 'مباراة جديدة في بطولة السباعيات.',
          nEn || 'New 7-a-side championship match.'
        ).lastInsertRowid
      );

      const dateAr = when.toLocaleString('ar-SA', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
      const dateEn = when.toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
      const title_ar = `مباراة جديدة: ${home.name_ar} ضد ${away.name_ar}`;
      const title_en = `New match: ${home.name_en} vs ${away.name_en}`;
      const body_ar = `📅 ${dateAr} — 📍 ${vAr}. يرجى تأكيد حضورك أو اعتذارك.`;
      const body_en = `📅 ${dateEn} — 📍 ${vEn}. Please confirm whether you will attend.`;

      const annId = Number(
        db.prepare(`
          INSERT INTO announcements (team_id, title_ar, title_en, body_ar, body_en, author_name_ar, author_name_en)
          VALUES (NULL, ?, ?, ?, ?, ?, ?)
        `).run(title_ar, title_en, body_ar, body_en, req.user.full_name_ar, req.user.full_name_en).lastInsertRowid
      );

      recipients = db.prepare('SELECT id FROM users WHERE id != ?').all(req.user.id).map((r) => r.id);
      const ins = db.prepare(`
        INSERT INTO notifications (user_id, type, match_id, announcement_id, title_ar, title_en, body_ar, body_en, read_at)
        VALUES (?, 'match_created', ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const uid of recipients) ins.run(uid, matchId, annId, title_ar, title_en, body_ar, body_en, null);
      // Also store a read copy for the admin so they can see & delete it from Notifications
      ins.run(req.user.id, matchId, annId, title_ar, title_en, body_ar, body_en, new Date().toISOString());
      db.exec('COMMIT;');
    } catch (e) {
      db.exec('ROLLBACK;');
      throw e;
    }

    // Push live notifications (only unread ones for recipients)
    const rows = db.prepare('SELECT * FROM notifications WHERE match_id = ? AND type = ? AND read_at IS NULL').all(matchId, 'match_created');
    for (const n of rows) bus?.emit('event', { type: 'notification', notification: n });

    const match = enrichMatch(db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId), req.user);
    res.status(201).json({
      match,
      notified: recipients.length,
      message_ar: `تم إنشاء المباراة وإرسال إشعار إلى ${recipients.length} مشترك.`,
      message_en: `Match created and ${recipients.length} subscribers notified.`
    });
  });

  // Any signed-in subscriber confirms attendance or absence
  router.put('/matches/:id/attendance', authenticate, (req, res) => {
    const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(Number(req.params.id));
    if (!match) return err(res, 404, 'MATCH_NOT_FOUND', 'المباراة غير موجودة.', 'Match not found.');
    if (match.status !== 'upcoming') {
      return err(res, 400, 'MATCH_NOT_UPCOMING', 'لا يمكن تأكيد الحضور لمباراة منتهية.', 'Attendance can only be set for upcoming matches.');
    }
    const status = req.body?.status;
    if (!['attending', 'not_attending'].includes(status)) {
      return err(res, 400, 'VALIDATION_ERROR', 'حالة الحضور غير صالحة.', 'Invalid attendance status.');
    }
    const user = db.prepare('SELECT id FROM users WHERE id = ?').get(req.user.id);
    if (!user) return err(res, 401, 'UNAUTHORIZED', 'يرجى تسجيل الدخول.', 'Authentication required.');

    db.prepare(`
      INSERT INTO match_attendance (match_id, user_id, status) VALUES (?, ?, ?)
      ON CONFLICT(match_id, user_id) DO UPDATE SET status = excluded.status, updated_at = datetime('now')
    `).run(match.id, user.id, status);

    // Mark this match's notification as read for the user
    db.prepare("UPDATE notifications SET read_at = datetime('now') WHERE user_id = ? AND match_id = ? AND read_at IS NULL").run(user.id, match.id);

    const attendance = attendanceSummary(match.id, req.user);
    bus?.emit('event', { type: 'attendance', match_id: match.id });
    res.json({
      attendance,
      message_ar: status === 'attending' ? 'تم تأكيد حضورك ✅' : 'تم تسجيل اعتذارك عن الحضور.',
      message_en: status === 'attending' ? 'Your attendance is confirmed ✅' : 'Your absence has been recorded.'
    });
  });

  // Admin deletes a match (when postponed or cancelled) and notifies subscribers
  router.delete('/matches/:id', authenticate, requireRoles(['admin']), (req, res) => {
    const matchId = Number(req.params.id);
    const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
    if (!match) return err(res, 404, 'MATCH_NOT_FOUND', 'المباراة غير موجودة.', 'Match not found.');

    const reason = req.body?.reason === 'postponed' || req.query?.reason === 'postponed' ? 'postponed' : 'cancelled';
    const note = String(req.body?.note || '').trim().slice(0, 300);

    const home = db.prepare('SELECT * FROM teams WHERE id = ?').get(match.home_team_id);
    const away = db.prepare('SELECT * FROM teams WHERE id = ?').get(match.away_team_id);
    const when = new Date(match.match_date);
    const dateAr = Number.isNaN(when.getTime())
      ? match.match_date
      : when.toLocaleString('ar-SA', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
    const dateEn = Number.isNaN(when.getTime())
      ? match.match_date
      : when.toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

    const labelAr = reason === 'postponed' ? 'تأجيل مباراة' : 'إلغاء مباراة';
    const labelEn = reason === 'postponed' ? 'Match postponed' : 'Match cancelled';
    const title_ar = `${labelAr}: ${home?.name_ar || ''} ضد ${away?.name_ar || ''}`;
    const title_en = `${labelEn}: ${home?.name_en || ''} vs ${away?.name_en || ''}`;
    const body_ar = `تم ${reason === 'postponed' ? 'تأجيل' : 'إلغاء'} المباراة المقررة (${dateAr} — ${match.venue_ar}) وحذفها من الجدول.${note ? ` ملاحظة: ${note}` : ''}`;
    const body_en = `The scheduled match (${dateEn} — ${match.venue_en}) has been ${reason} and removed from the schedule.${note ? ` Note: ${note}` : ''}`;
    const notifType = reason === 'postponed' ? 'match_postponed' : 'match_cancelled';

    const insertedNotifIds = [];
    db.exec('BEGIN;');
    try {
      db.prepare('DELETE FROM matches WHERE id = ?').run(matchId);

      const annId = Number(
        db.prepare(`
          INSERT INTO announcements (team_id, title_ar, title_en, body_ar, body_en, author_name_ar, author_name_en)
          VALUES (NULL, ?, ?, ?, ?, ?, ?)
        `).run(title_ar, title_en, body_ar, body_en, req.user.full_name_ar, req.user.full_name_en).lastInsertRowid
      );

      const recipients = db.prepare('SELECT id FROM users WHERE id != ?').all(req.user.id).map((r) => r.id);
      const ins = db.prepare(`
        INSERT INTO notifications (user_id, type, match_id, announcement_id, title_ar, title_en, body_ar, body_en, read_at)
        VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)
      `);
      for (const uid of recipients) {
        insertedNotifIds.push(Number(ins.run(uid, notifType, annId, title_ar, title_en, body_ar, body_en, null).lastInsertRowid));
      }
      ins.run(req.user.id, notifType, annId, title_ar, title_en, body_ar, body_en, new Date().toISOString());

      db.exec('COMMIT;');
    } catch (e) {
      db.exec('ROLLBACK;');
      throw e;
    }

    for (const nid of insertedNotifIds) {
      const n = db.prepare('SELECT * FROM notifications WHERE id = ?').get(nid);
      if (n) bus?.emit('event', { type: 'notification', notification: n });
    }
    bus?.emit('event', { type: 'match_deleted', match_id: matchId });

    res.json({
      deleted_id: matchId,
      reason,
      notified: insertedNotifIds.length,
      message_ar: reason === 'postponed'
        ? 'تم حذف المباراة بسبب التأجيل وإشعار جميع المشتركين.'
        : 'تم حذف المباراة الملغاة وإشعار جميع المشتركين.',
      message_en: `Match deleted (${reason}) and all subscribers notified.`
    });
  });

  // Trigger random team draw manually (admin/coach)
  router.post('/matches/:id/draw', authenticate, requireRoles(['admin', 'coach']), (req, res) => {
    const result = performRandomDraw(db, bus, Number(req.params.id), { force: true });
    if (!result.ok) {
      return err(res, result.status, result.error, result.message_ar, result.message_en);
    }
    res.json({
      draw: result.draw,
      message_ar: result.message_ar,
      message_en: result.message_en
    });
  });

  // Complete a match, save score/stats/MVP/report, and update player goals/assists/appearances
  router.post('/matches/:id/complete', authenticate, requireRoles(['admin', 'coach']), (req, res) => {
    const matchId = Number(req.params.id);
    const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
    if (!match) return err(res, 404, 'MATCH_NOT_FOUND', 'المباراة غير موجودة.', 'Match not found.');

    const homeScore = Number(req.body?.home_score);
    const awayScore = Number(req.body?.away_score);
    if (!Number.isInteger(homeScore) || homeScore < 0 || !Number.isInteger(awayScore) || awayScore < 0) {
      return err(res, 400, 'VALIDATION_ERROR', 'يرجى إدخال نتيجة صحيحة للمباراة.', 'Valid non-negative scores are required.');
    }

    const oldStats = match.stats_json ? JSON.parse(match.stats_json) : EMPTY_STATS;
    const inStats = req.body?.stats || {};
    const stats = {
      possessionHome: Number(inStats.possessionHome ?? oldStats.possessionHome ?? 50),
      possessionAway: Number(inStats.possessionAway ?? oldStats.possessionAway ?? 50),
      shotsHome: Math.max(0, Number(inStats.shotsHome ?? oldStats.shotsHome ?? 0)),
      shotsAway: Math.max(0, Number(inStats.shotsAway ?? oldStats.shotsAway ?? 0)),
      shotsOnTargetHome: Math.max(0, Number(inStats.shotsOnTargetHome ?? oldStats.shotsOnTargetHome ?? 0)),
      shotsOnTargetAway: Math.max(0, Number(inStats.shotsOnTargetAway ?? oldStats.shotsOnTargetAway ?? 0)),
      cornersHome: Math.max(0, Number(inStats.cornersHome ?? oldStats.cornersHome ?? 0)),
      cornersAway: Math.max(0, Number(inStats.cornersAway ?? oldStats.cornersAway ?? 0)),
      foulsHome: Math.max(0, Number(inStats.foulsHome ?? oldStats.foulsHome ?? 0)),
      foulsAway: Math.max(0, Number(inStats.foulsAway ?? oldStats.foulsAway ?? 0)),
      yellowCardsHome: Math.max(0, Number(inStats.yellowCardsHome ?? oldStats.yellowCardsHome ?? 0)),
      yellowCardsAway: Math.max(0, Number(inStats.yellowCardsAway ?? oldStats.yellowCardsAway ?? 0)),
      mvpAr: String(req.body?.mvp_ar ?? inStats.mvpAr ?? oldStats.mvpAr ?? '').trim() || 'غير محدد',
      mvpEn: String(req.body?.mvp_en ?? inStats.mvpEn ?? req.body?.mvp_ar ?? oldStats.mvpEn ?? '').trim() || 'TBD'
    };

    const reportAr = String(req.body?.report_ar ?? match.report_ar ?? '').trim().slice(0, 1000);
    const reportEn = String(req.body?.report_en ?? reportAr ?? match.report_en ?? '').trim().slice(0, 1000);
    const scorers = Array.isArray(req.body?.scorers) ? req.body.scorers : []; // [{ player_id, goals, assists }]
    const wasUpcoming = match.status === 'upcoming';

    const homeTeam = db.prepare('SELECT * FROM teams WHERE id = ?').get(match.home_team_id);
    const awayTeam = db.prepare('SELECT * FROM teams WHERE id = ?').get(match.away_team_id);

    const notifIds = [];
    db.exec('BEGIN;');
    try {
      db.prepare(`
        UPDATE matches
        SET status = 'completed', home_score = ?, away_score = ?, stats_json = ?, report_ar = ?, report_en = ?
        WHERE id = ?
      `).run(homeScore, awayScore, JSON.stringify(stats), reportAr, reportEn, matchId);

      // Update player stats only on first completion to avoid double counting
      if (wasUpcoming) {
        db.prepare('UPDATE players SET matches_played = matches_played + 1 WHERE team_id IN (?, ?) AND status = ?')
          .run(match.home_team_id, match.away_team_id, 'active');

        const incStmt = db.prepare('UPDATE players SET goals = goals + ?, assists = assists + ? WHERE id = ?');
        for (const s of scorers) {
          const pid = Number(s.player_id);
          const g = Math.max(0, Number(s.goals) || 0);
          const a = Math.max(0, Number(s.assists) || 0);
          if (pid && (g > 0 || a > 0)) incStmt.run(g, a, pid);
        }

        const title_ar = `🏁 نهاية المباراة: ${homeTeam?.name_ar || ''} ${homeScore} - ${awayScore} ${awayTeam?.name_ar || ''}`;
        const title_en = `🏁 Full time: ${homeTeam?.name_en || ''} ${homeScore} - ${awayScore} ${awayTeam?.name_en || ''}`;
        const body_ar = `${reportAr || 'تم تسجيل النتيجة النهائية وتحديث الإحصائيات.'}${stats.mvpAr && stats.mvpAr !== 'غير محدد' ? ` · أفضل لاعب: ${stats.mvpAr}` : ''}`;
        const body_en = `${reportEn || 'Final score and stats have been recorded.'}`;

        const annId = Number(
          db.prepare(`
            INSERT INTO announcements (team_id, title_ar, title_en, body_ar, body_en, author_name_ar, author_name_en)
            VALUES (NULL, ?, ?, ?, ?, ?, ?)
          `).run(title_ar, title_en, body_ar, body_en, req.user.full_name_ar, req.user.full_name_en).lastInsertRowid
        );

        const ins = db.prepare(`
          INSERT INTO notifications (user_id, type, match_id, announcement_id, title_ar, title_en, body_ar, body_en)
          VALUES (?, 'match_completed', ?, ?, ?, ?, ?, ?)
        `);
        for (const u of db.prepare('SELECT id FROM users WHERE id != ?').all(req.user.id)) {
          notifIds.push(Number(ins.run(u.id, matchId, annId, title_ar, title_en, body_ar, body_en).lastInsertRowid));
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
    bus?.emit('event', { type: 'attendance', match_id: matchId });
    bus?.emit('event', { type: 'announcement' });

    const updated = enrichMatch(db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId), req.user);
    res.json({
      match: updated,
      message_ar: 'تم حفظ النتيجة النهائية وتحديث إحصائيات اللاعبين بنجاح 🏁',
      message_en: 'Match result and player statistics updated successfully.'
    });
  });

  // Leaderboard: top scorers, top assists, and team head-to-head standings
  router.get('/stats/leaderboard', (req, res) => {
    const teams = db.prepare('SELECT * FROM teams ORDER BY id ASC').all().map((t) => formatTeam(db, t));
    const teamMap = Object.fromEntries(teams.map((t) => [t.id, t]));
    const standingsMap = Object.fromEntries(
      teams.map((t) => [
        t.id,
        { team: t, played: 0, wins: 0, draws: 0, losses: 0, gf: 0, ga: 0, gd: 0, points: 0 }
      ])
    );

    const completed = db.prepare("SELECT * FROM matches WHERE status = 'completed'").all();
    for (const m of completed) {
      const hs = Number(m.home_score ?? 0);
      const as = Number(m.away_score ?? 0);
      const h = standingsMap[m.home_team_id];
      const a = standingsMap[m.away_team_id];
      if (!h || !a) continue;
      h.played += 1; a.played += 1;
      h.gf += hs; h.ga += as;
      a.gf += as; a.ga += hs;
      if (hs > as) {
        h.wins += 1; h.points += 3; a.losses += 1;
      } else if (as > hs) {
        a.wins += 1; a.points += 3; h.losses += 1;
      } else {
        h.draws += 1; a.draws += 1; h.points += 1; a.points += 1;
      }
    }

    const standings = Object.values(standingsMap)
      .map((s) => ({ ...s, gd: s.gf - s.ga }))
      .sort((x, y) => y.points - x.points || y.gd - x.gd || y.gf - x.gf);

    const allPlayers = db.prepare('SELECT * FROM players ORDER BY goals DESC, assists DESC, id ASC').all();
    const enrichPlayer = (p) => ({ ...p, team: teamMap[p.team_id] || null });

    res.json({
      standings,
      top_scorers: [...allPlayers].sort((x, y) => y.goals - x.goals || y.assists - x.assists).slice(0, 7).map(enrichPlayer),
      top_assists: [...allPlayers].sort((x, y) => y.assists - x.assists || y.goals - x.goals).slice(0, 7).map(enrichPlayer)
    });
  });

  router.get('/announcements', (req, res) => {
    const rows = db.prepare('SELECT * FROM announcements ORDER BY created_at DESC, id DESC').all();
    const announcements = rows.map((a) => {
      const teamRaw = a.team_id ? db.prepare('SELECT * FROM teams WHERE id = ?').get(a.team_id) : null;
      return { ...a, team: teamRaw ? formatTeam(db, teamRaw) : null };
    });
    res.json({ announcements });
  });

  // Admin deletes an announcement (and any linked notifications across all users)
  router.delete('/announcements/:id', authenticate, requireRoles(['admin']), (req, res) => {
    const annId = Number(req.params.id);
    const ann = db.prepare('SELECT * FROM announcements WHERE id = ?').get(annId);
    if (!ann) return err(res, 404, 'NOT_FOUND', 'الإشعار غير موجود.', 'Announcement not found.');

    db.exec('BEGIN;');
    try {
      db.prepare('DELETE FROM notifications WHERE announcement_id = ? OR (title_ar = ? AND body_ar = ?)').run(
        annId,
        ann.title_ar,
        ann.body_ar
      );
      db.prepare('DELETE FROM announcements WHERE id = ?').run(annId);
      db.exec('COMMIT;');
    } catch (e) {
      db.exec('ROLLBACK;');
      throw e;
    }

    bus?.emit('event', { type: 'notification_deleted', announcement_id: annId });
    bus?.emit('event', { type: 'announcement' });
    res.json({
      deleted_id: annId,
      message_ar: 'تم حذف الإشعار لدى جميع المستخدمين.',
      message_en: 'Notification deleted for all users.'
    });
  });

  return router;
}
