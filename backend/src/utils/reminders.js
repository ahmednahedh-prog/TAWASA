import { performRandomDraw, MIN_DRAW_CAPACITY } from './teamDraw.js';

// Sends automatic match reminders to all users 60 and 30 minutes before kickoff,
// and performs automatic random team draw at 30 min before kickoff when attendance is full.
const REMINDERS = [
  { kind: '60', minutes: 60, labelAr: 'بعد ساعة', labelEn: 'in 1 hour' },
  { kind: '30', minutes: 30, labelAr: 'بعد نصف ساعة', labelEn: 'in 30 minutes' }
];

export function ensureReminderTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS match_reminders (
      match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      sent_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (match_id, kind)
    );
  `);
}

export function checkMatchReminders(db, bus, now = Date.now()) {
  ensureReminderTable(db);
  const matches = db.prepare("SELECT * FROM matches WHERE status = 'upcoming'").all();
  const sentCheck = db.prepare('SELECT 1 FROM match_reminders WHERE match_id = ? AND kind = ?');
  const markSent = db.prepare('INSERT OR IGNORE INTO match_reminders (match_id, kind) VALUES (?, ?)');
  let sentCount = 0;

  for (const match of matches) {
    const start = new Date(match.match_date).getTime();
    if (!Number.isFinite(start) || now >= start) continue;

    // Find the most urgent reminder that is due (so a match created 20 min before kickoff only gets the 30-min one)
    const due = REMINDERS.filter((r) => now >= start - r.minutes * 60000);
    if (!due.length) continue;
    const reminder = due[due.length - 1];
    if (sentCheck.get(match.id, reminder.kind)) continue;

    const home = db.prepare('SELECT * FROM teams WHERE id = ?').get(match.home_team_id);
    const away = db.prepare('SELECT * FROM teams WHERE id = ?').get(match.away_team_id);
    const when = new Date(start);
    const timeAr = when.toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit' });
    const timeEn = when.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

    const title_ar = `⏰ تذكير: المباراة تبدأ ${reminder.labelAr}`;
    const title_en = `⏰ Reminder: match starts ${reminder.labelEn}`;
    const body_ar = `${home?.name_ar || ''} ضد ${away?.name_ar || ''} — الساعة ${timeAr} في ${match.venue_ar}.`;
    const body_en = `${home?.name_en || ''} vs ${away?.name_en || ''} — at ${timeEn}, ${match.venue_en}.`;

    const ids = [];
    db.exec('BEGIN;');
    try {
      const ins = db.prepare(`
        INSERT INTO notifications (user_id, type, match_id, title_ar, title_en, body_ar, body_en)
        VALUES (?, 'match_reminder', ?, ?, ?, ?, ?)
      `);
      for (const u of db.prepare('SELECT id FROM users').all()) {
        ids.push(Number(ins.run(u.id, match.id, title_ar, title_en, body_ar, body_en).lastInsertRowid));
      }
      // Mark this and any earlier (skipped) reminders as sent
      for (const r of due) markSent.run(match.id, r.kind);
      db.exec('COMMIT;');
    } catch (e) {
      db.exec('ROLLBACK;');
      throw e;
    }

    for (const id of ids) {
      const n = db.prepare('SELECT * FROM notifications WHERE id = ?').get(id);
      if (n) bus?.emit('event', { type: 'notification', notification: n });
    }
    sentCount++;

    // At 30 min before kickoff, if at least 12 players confirmed (6v6 on pitch; sub is optional), auto-draw randomly!
    if (reminder.kind === '30' && !match.draw_json) {
      const { cnt: attendingCount } = db
        .prepare("SELECT COUNT(*) AS cnt FROM match_attendance WHERE match_id = ? AND status = 'attending'")
        .get(match.id);
      if (attendingCount >= MIN_DRAW_CAPACITY) {
        performRandomDraw(db, bus, match.id, { force: false, requiredCount: MIN_DRAW_CAPACITY });
      }
    }
  }
  return sentCount;
}

export function startReminderScheduler(db, bus, intervalMs = 30000) {
  ensureReminderTable(db);
  const tick = () => {
    try {
      checkMatchReminders(db, bus);
    } catch (e) {
      console.error('Reminder scheduler error:', e);
    }
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
