import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { checkMatchReminders } from '../src/utils/reminders.js';

test('automatic match reminders fire once at 60 min and once at 30 min before kickoff', () => {
  const uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawasa-rem-'));
  try {
    const { db, bus } = createApp({ dbPath: ':memory:', uploadsDir });
    const events = [];
    bus.on('event', (evt) => events.push(evt));

    // Set kickoff to 2 hours from now
    const now = Date.parse('2026-12-30T18:00:00Z');
    const kickoffIso = '2026-12-30T20:00:00Z';
    const matchId = Number(
      db.prepare(`
        INSERT INTO matches (home_team_id, away_team_id, match_date, venue_ar, venue_en, status, stats_json, report_ar, report_en)
        VALUES (1, 2, ?, 'ملعب التذكير', 'Reminder Pitch', 'upcoming', '{}', '', '')
      `).run(kickoffIso).lastInsertRowid
    );

    const userCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;

    // 90 minutes before: nothing due
    assert.equal(checkMatchReminders(db, bus, now + 30 * 60000), 0);
    assert.equal(events.length, 0);

    // 59 minutes before: 1-hour reminder fires for all users
    assert.equal(checkMatchReminders(db, bus, now + 61 * 60000), 1);
    assert.equal(events.length, userCount);
    const first = db.prepare('SELECT * FROM notifications WHERE match_id = ?').all(matchId);
    assert.equal(first.length, userCount);
    assert.equal(first[0].type, 'match_reminder');
    assert.match(first[0].title_ar, /بعد ساعة/);

    // Calling again at 50 minutes before: does not duplicate
    assert.equal(checkMatchReminders(db, bus, now + 70 * 60000), 0);

    // 29 minutes before: 30-minute reminder fires for all users
    assert.equal(checkMatchReminders(db, bus, now + 91 * 60000), 1);
    const all = db.prepare('SELECT * FROM notifications WHERE match_id = ? ORDER BY id DESC').all(matchId);
    assert.equal(all.length, userCount * 2);
    assert.match(all[0].title_ar, /بعد نصف ساعة/);

    // Calling again at 10 minutes before: does not duplicate
    assert.equal(checkMatchReminders(db, bus, now + 110 * 60000), 0);

    // After kickoff: nothing fires
    assert.equal(checkMatchReminders(db, bus, now + 125 * 60000), 0);
  } finally {
    fs.rmSync(uploadsDir, { recursive: true, force: true });
  }
});
