import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { checkMatchReminders } from '../src/utils/reminders.js';

let server, base, uploadsDir, appDb, appBus;
const tok = {};

async function api(method, url, { token, body, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(base + url, { method, headers, body: payload });
  return { status: res.status, json: await res.json().catch(() => null) };
}

before(async () => {
  uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawasa-feat-'));
  const created = createApp({ dbPath: ':memory:', uploadsDir });
  appDb = created.db;
  appBus = created.bus;
  await new Promise((r) => { server = created.app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
  for (const [u, p] of [['admin', 'admin123'], ['coach', 'coach123'], ['player', 'player123']]) {
    tok[u] = (await api('POST', '/auth/login', { body: { username: u, password: p } })).json.token;
  }
});

after(() => {
  server.closeAllConnections?.();
  server.close();
  fs.rmSync(uploadsDir, { recursive: true, force: true });
  fs.rmSync(`${uploadsDir}-avatars`, { recursive: true, force: true });
  fs.rmSync(`${uploadsDir}-chat`, { recursive: true, force: true });
});

test('auto random team draw runs at 30 minutes before kickoff with 12 players (6v6 without requiring substitute)', async () => {
  // Seed extra users so 12 distinct users can attend
  for (let i = 1; i <= 8; i++) {
    await api('POST', '/users', {
      token: tok.admin,
      body: { username: `drawp${i}`, password: 'p123', full_name_ar: `لاعب قرعة ${i}`, role: 'player', team_id: i % 2 === 0 ? 1 : 2 }
    });
  }
  const allUsers = appDb.prepare('SELECT id FROM users ORDER BY id ASC LIMIT 12').all();
  assert.equal(allUsers.length, 12);

  const kickoffIso = '2027-01-10T20:00:00Z';
  const matchId = Number(
    appDb.prepare(`
      INSERT INTO matches (home_team_id, away_team_id, match_date, venue_ar, venue_en, status, stats_json, report_ar, report_en)
      VALUES (1, 2, ?, 'ملعب القرعة', 'Draw Arena', 'upcoming', '{}', '', '')
    `).run(kickoffIso).lastInsertRowid
  );

  const insAtt = appDb.prepare("INSERT INTO match_attendance (match_id, user_id, status) VALUES (?, ?, 'attending')");
  for (const u of allUsers) insAtt.run(matchId, u.id);

  // At 60 min before: reminder fires, draw does NOT fire yet
  checkMatchReminders(appDb, appBus, Date.parse('2027-01-10T19:01:00Z'));
  let m = (await api('GET', `/matches/${matchId}`, { token: tok.admin })).json.match;
  assert.equal(m.draw, null);

  // At 29 min before kickoff: auto random draw fires and splits 12 into 6 + 6!
  checkMatchReminders(appDb, appBus, Date.parse('2027-01-10T19:31:00Z'));
  m = (await api('GET', `/matches/${matchId}`, { token: tok.admin })).json.match;
  assert.ok(m.draw);
  assert.equal(m.draw.automatic, true);
  assert.equal(m.draw.total_players, 12);
  assert.equal(m.draw.home.length, 6);
  assert.equal(m.draw.away.length, 6);

  // No player duplicated across both teams
  const ids = [...m.draw.home, ...m.draw.away].map((p) => p.user_id);
  assert.equal(new Set(ids).size, 12);

  // Personalized draw notification tells each player which team they were assigned to
  const drawnNotifs = appDb
    .prepare("SELECT * FROM notifications WHERE match_id = ? AND type = 'match_draw'")
    .all(matchId);
  assert.ok(drawnNotifs.some((n) => n.title_ar.includes('تم وضعك في')));
});

test('complete match records score, increments player stats, and updates leaderboard', async () => {
  const created = await api('POST', '/matches', {
    token: tok.admin,
    body: {
      home_team_id: 1,
      away_team_id: 2,
      match_date: new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 16),
      venue_ar: 'ملعب النهائي'
    }
  });
  const matchId = created.json.match.id;
  const p1 = appDb.prepare('SELECT id, goals FROM players WHERE team_id = 1 LIMIT 1').get();

  const comp = await api('POST', `/matches/${matchId}/complete`, {
    token: tok.admin,
    body: {
      home_score: 3,
      away_score: 1,
      mvp_ar: 'بطل المباراة',
      report_ar: 'فوز مستحق',
      scorers: [{ player_id: p1.id, goals: 2, assists: 1 }]
    }
  });
  assert.equal(comp.status, 200);
  assert.equal(comp.json.match.status, 'completed');
  assert.equal(comp.json.match.home_score, 3);

  const p1After = appDb.prepare('SELECT goals FROM players WHERE id = ?').get(p1.id);
  assert.equal(p1After.goals, p1.goals + 2);

  const lb = await api('GET', '/stats/leaderboard', { token: tok.player });
  assert.equal(lb.status, 200);
  assert.equal(lb.json.standings.length, 2);
  assert.ok(lb.json.top_scorers.length > 0);
});

test('chat supports image upload, reply, edit, and emoji reactions + user audit logs work', async () => {
  const PNG = Buffer.from(
    '89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D4944415478DA63F8FFFF3F0005FE02FEA7D6A4DF0000000049454E44AE426082',
    'hex'
  );
  const fd = new FormData();
  fd.append('body', 'هدف عالمي!');
  fd.append('image', new Blob([PNG], { type: 'image/png' }), 'goal.png');
  const m1 = await api('POST', '/chat/rooms/general/messages', { token: tok.player, form: fd });
  assert.equal(m1.status, 201);
  assert.match(m1.json.message.image_url, /^\/api\/uploads\/chat\/chat-.*\.png$/);

  const m2 = await api('POST', '/chat/rooms/general/messages', {
    token: tok.admin,
    body: { body: 'رائع فعلاً', reply_to_id: m1.json.message.id }
  });
  assert.equal(m2.status, 201);
  assert.equal(m2.json.message.reply_to.id, m1.json.message.id);

  const ed = await api('PUT', `/chat/messages/${m2.json.message.id}`, {
    token: tok.admin,
    body: { body: 'هدف خرافي فعلاً!' }
  });
  assert.equal(ed.status, 200);
  assert.equal(ed.json.message.body, 'هدف خرافي فعلاً!');
  assert.ok(ed.json.message.edited_at);

  const rx = await api('POST', `/chat/messages/${m1.json.message.id}/react`, {
    token: tok.admin,
    body: { emoji: '⚽' }
  });
  assert.equal(rx.status, 200);
  assert.equal(rx.json.message.reactions['⚽'].length, 1);

  const userLogs = await api('GET', '/audit-logs?entity_type=users', { token: tok.admin });
  assert.equal(userLogs.status, 200);
  assert.ok(userLogs.json.logs.some((l) => l.action === 'user_created'));

  // Deleting a chat message with an image physically deletes the image file from disk
  const imgName = path.basename(m1.json.message.image_url);
  const imgPath = path.join(`${uploadsDir}-chat`, imgName);
  assert.equal(fs.existsSync(imgPath), true);
  await api('DELETE', `/chat/messages/${m1.json.message.id}`, { token: tok.player });
  assert.equal(fs.existsSync(imgPath), false);
});
