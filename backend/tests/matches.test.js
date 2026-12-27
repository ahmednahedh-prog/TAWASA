import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';

let server, base, uploadsDir;
const tok = {};

async function api(method, url, { token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}

const future = () => new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 16);
const newMatch = (o = {}) => ({ home_team_id: 1, away_team_id: 2, match_date: future(), venue_ar: 'ملعب الاختبار', ...o });

before(async () => {
  uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawasa-match-'));
  const { app } = createApp({ dbPath: ':memory:', uploadsDir });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
  for (const [u, p] of [['admin', 'admin123'], ['coach', 'coach123'], ['player', 'player123'], ['player3', 'player123']]) {
    tok[u] = (await api('POST', '/auth/login', { body: { username: u, password: p } })).json.token;
  }
});

after(() => {
  server.closeAllConnections?.();
  server.close();
  fs.rmSync(uploadsDir, { recursive: true, force: true });
});

test('only admin can create matches', async () => {
  assert.equal((await api('POST', '/matches', { body: newMatch() })).status, 401);
  assert.equal((await api('POST', '/matches', { token: tok.coach, body: newMatch() })).status, 403);
  assert.equal((await api('POST', '/matches', { token: tok.player, body: newMatch() })).status, 403);
});

test('match validation', async () => {
  let r = await api('POST', '/matches', { token: tok.admin, body: newMatch({ away_team_id: 1 }) });
  assert.equal(r.json.error, 'SAME_TEAM');
  r = await api('POST', '/matches', { token: tok.admin, body: newMatch({ match_date: '2020-01-01T10:00' }) });
  assert.equal(r.json.error, 'DATE_IN_PAST');
  r = await api('POST', '/matches', { token: tok.admin, body: newMatch({ venue_ar: '' }) });
  assert.equal(r.status, 400);
  r = await api('POST', '/matches', { token: tok.admin, body: newMatch({ venue_lat: 120, venue_lng: 45 }) });
  assert.equal(r.json.error, 'INVALID_COORDS');
  r = await api('POST', '/matches', { token: tok.admin, body: newMatch({ venue_map_url: 'javascript:alert(1)' }) });
  assert.equal(r.json.error, 'INVALID_MAP_URL');
});

test('creating a match stores map pin coordinates and generates Google Maps URL without requiring venue_en', async () => {
  const r = await api('POST', '/matches', {
    token: tok.admin,
    body: newMatch({ venue_ar: 'ملعب الجوهرة', venue_lat: 21.7627, venue_lng: 39.1645 })
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.match.venue_en, 'ملعب الجوهرة');
  assert.equal(r.json.match.venue_lat, 21.7627);
  assert.equal(r.json.match.venue_lng, 39.1645);
  assert.match(r.json.match.map_url, /google\.com\/maps\?q=21\.7627/);
  // Clean up so next test sees expected match notifications count
  await api('DELETE', `/matches/${r.json.match.id}`, { token: tok.admin });
  await api('POST', '/notifications/read-all', { token: tok.player });
});

test('creating a match notifies every subscriber live and in their inbox', async () => {
  const ctrl = new AbortController();
  try {
    const stream = await fetch(`${base}/chat/stream?token=${tok.player3}`, { signal: ctrl.signal });
    const reader = stream.body.getReader();
    const dec = new TextDecoder();

    const before = (await api('GET', '/notifications', { token: tok.player })).json.unread_count;
    const r = await api('POST', '/matches', { token: tok.admin, body: newMatch() });
    assert.equal(r.status, 201);
    assert.equal(r.json.notified, 5); // all subscribers except the admin who created it
    assert.equal(r.json.match.status, 'upcoming');

    let buf = '';
    while (!buf.includes('event: notification')) buf += dec.decode((await reader.read()).value);
    assert.match(buf, /match_created/);

    const inbox = await api('GET', '/notifications', { token: tok.player });
    assert.equal(inbox.json.unread_count, before + 1);
    assert.equal(inbox.json.notifications[0].match_id, r.json.match.id);
    // Admin who created it is not notified
    assert.equal((await api('GET', '/notifications', { token: tok.admin })).json.unread_count, 0);
    // Also posted as announcement
    const ann = await api('GET', '/announcements', { token: tok.player });
    assert.ok(ann.json.announcements[0].title_ar.includes('مباراة جديدة'));
  } finally {
    ctrl.abort();
  }
});

test('subscribers confirm or decline attendance', async () => {
  const matchId = (await api('GET', '/notifications', { token: tok.player })).json.notifications[0].match_id;
  let r = await api('PUT', `/matches/${matchId}/attendance`, { token: tok.player, body: { status: 'attending' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.attendance.my_status, 'attending');
  assert.equal(r.json.attendance.attending, 1);

  r = await api('PUT', `/matches/${matchId}/attendance`, { token: tok.player3, body: { status: 'not_attending' } });
  assert.equal(r.json.attendance.not_attending, 1);

  // Changing mind updates rather than duplicates
  r = await api('PUT', `/matches/${matchId}/attendance`, { token: tok.player3, body: { status: 'attending' } });
  assert.equal(r.json.attendance.attending, 2);
  assert.equal(r.json.attendance.not_attending, 0);

  // Responding marks the notification as read
  assert.equal((await api('GET', '/notifications', { token: tok.player })).json.notifications[0].read_at !== null, true);

  const d = await api('GET', `/matches/${matchId}`, { token: tok.admin });
  assert.equal(d.json.attendance_list.length, 2);
  assert.equal(d.json.match.attendance.no_response, d.json.match.attendance.total - 2);
  // Unauthenticated users cannot access matches at all
  assert.equal((await api('GET', `/matches/${matchId}`)).status, 401);
});

test('attendance rules', async () => {
  assert.equal((await api('PUT', '/matches/1/attendance', { body: { status: 'attending' } })).status, 401);
  // Match 1 is a completed seeded match
  assert.equal((await api('PUT', '/matches/1/attendance', { token: tok.player, body: { status: 'attending' } })).json.error, 'MATCH_NOT_UPCOMING');
  assert.equal((await api('PUT', '/matches/3/attendance', { token: tok.player, body: { status: 'maybe' } })).status, 400);
});

test('notifications can be marked read', async () => {
  await api('POST', '/notifications/read-all', { token: tok.coach });
  assert.equal((await api('GET', '/notifications', { token: tok.coach })).json.unread_count, 0);
  assert.equal((await api('POST', '/notifications/99999/read', { token: tok.coach })).status, 404);
});

test('admin can delete postponed or cancelled matches and notify subscribers', async () => {
  const created = await api('POST', '/matches', { token: tok.admin, body: newMatch() });
  const matchId = created.json.match.id;

  assert.equal((await api('DELETE', `/matches/${matchId}`)).status, 401);
  assert.equal((await api('DELETE', `/matches/${matchId}`, { token: tok.coach })).status, 403);
  assert.equal((await api('DELETE', `/matches/${matchId}`, { token: tok.player })).status, 403);

  const del = await api('DELETE', `/matches/${matchId}`, {
    token: tok.admin,
    body: { reason: 'postponed', note: 'لسوء الأحوال الجوية' }
  });
  assert.equal(del.status, 200);
  assert.equal(del.json.reason, 'postponed');
  assert.equal(del.json.notified, 5);

  assert.equal((await api('GET', `/matches/${matchId}`, { token: tok.player })).status, 404);
  assert.equal((await api('DELETE', `/matches/${matchId}`, { token: tok.admin })).status, 404);

  const inbox = await api('GET', '/notifications', { token: tok.player });
  assert.equal(inbox.json.notifications[0].type, 'match_postponed');
  assert.match(inbox.json.notifications[0].body_ar, /لسوء الأحوال الجوية/);
});

test('admin can broadcast custom notifications (e.g. match win score) to all app users', async () => {
  const payload = {
    team_id: 1,
    title_ar: 'فوز كبير اليوم!',
    body_ar: 'فاز فريق الطواسه اليوم بنتيجة 5 - 2 في مباراة رائعة!'
  };
  assert.equal((await api('POST', '/notifications/broadcast', { body: payload })).status, 401);
  assert.equal((await api('POST', '/notifications/broadcast', { token: tok.coach, body: payload })).status, 403);
  assert.equal((await api('POST', '/notifications/broadcast', { token: tok.player, body: payload })).status, 403);
  assert.equal((await api('POST', '/notifications/broadcast', { token: tok.admin, body: { title_ar: '', body_ar: 'x' } })).status, 400);

  const res = await api('POST', '/notifications/broadcast', { token: tok.admin, body: payload });
  assert.equal(res.status, 201);
  assert.equal(res.json.notified, 5);

  // Appears in every user's notifications with team_id
  for (const u of ['player', 'player3', 'coach']) {
    const inbox = await api('GET', '/notifications', { token: tok[u] });
    assert.equal(inbox.json.notifications[0].type, 'admin_broadcast');
    assert.equal(inbox.json.notifications[0].team_id, 1);
    assert.match(inbox.json.notifications[0].body_ar, /5 - 2/);
  }

  // Also appears in announcements with the winning team's logo for authenticated users
  const ann = await api('GET', '/announcements', { token: tok.player });
  assert.equal(ann.json.announcements[0].title_ar, 'فوز كبير اليوم!');
  assert.ok(ann.json.announcements[0].team.logo_url);
});

test('admin can delete notifications across all users while non-admins cannot', async () => {
  const playerInboxBefore = await api('GET', '/notifications', { token: tok.player });
  const targetNotif = playerInboxBefore.json.notifications.find((n) => n.title_ar === 'فوز كبير اليوم!');
  assert.ok(targetNotif);

  // Coach and player cannot delete notifications
  assert.equal((await api('DELETE', `/notifications/${targetNotif.id}`, { token: tok.coach })).status, 403);
  assert.equal((await api('DELETE', `/notifications/${targetNotif.id}`, { token: tok.player })).status, 403);

  // Admin deletes the notification -> removed for all users AND from announcements
  const del = await api('DELETE', `/notifications/${targetNotif.id}`, { token: tok.admin });
  assert.equal(del.status, 200);

  for (const u of ['player', 'player3', 'coach', 'admin']) {
    const inbox = await api('GET', '/notifications', { token: tok[u] });
    assert.ok(inbox.json.notifications.every((n) => n.title_ar !== 'فوز كبير اليوم!'));
  }
  const ann = await api('GET', '/announcements', { token: tok.player });
  assert.ok(ann.json.announcements.every((a) => a.title_ar !== 'فوز كبير اليوم!'));
});

test('health check and FCM device token registration work', async () => {
  const h = await api('GET', '/health');
  assert.equal(h.status, 200);
  assert.equal(h.json.status, 'ok');

  assert.equal((await api('POST', '/notifications/device-token', { body: { token: 'abc' } })).status, 401);
  assert.equal((await api('POST', '/notifications/device-token', { token: tok.player, body: { token: '' } })).status, 400);
  const reg = await api('POST', '/notifications/device-token', {
    token: tok.player,
    body: { token: 'fcm-test-device-token-123', platform: 'android' }
  });
  assert.equal(reg.status, 200);
  assert.equal(reg.json.ok, true);

  const rem = await api('DELETE', '/notifications/device-token', {
    token: tok.player,
    body: { token: 'fcm-test-device-token-123' }
  });
  assert.equal(rem.status, 200);
});
