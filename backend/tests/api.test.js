import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';

let server;
let base;
let uploadsDir;
const tokens = {};

const PNG = Buffer.from(
  '89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D4944415478DA63F8FFFF3F0005FE02FEA7D6A4DF0000000049454E44AE426082',
  'hex'
);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32), Buffer.from([0xff, 0xd9])]);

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
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-json */ }
  return { status: res.status, json };
}

function logoForm(buf, name, type) {
  const fd = new FormData();
  fd.append('logo', new Blob([buf], { type }), name);
  return fd;
}

before(async () => {
  uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawasa-logos-'));
  const { app } = createApp({ dbPath: ':memory:', uploadsDir });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
  for (const [u, p] of [['admin', 'admin123'], ['coach', 'coach123'], ['player', 'player123']]) {
    const r = await api('POST', '/auth/login', { body: { username: u, password: p } });
    assert.equal(r.status, 200);
    tokens[u] = r.json.token;
  }
});

after(() => {
  server.close();
  fs.rmSync(uploadsDir, { recursive: true, force: true });
});

const newPlayer = (n) => ({ full_name_ar: `لاعب ${n}`, full_name_en: `Player ${n}`, jersey_number: n, position: 'MID' });

test('teams list both teams with 7-player capacity (requires auth)', async () => {
  assert.equal((await api('GET', '/teams')).status, 401);
  const r = await api('GET', '/teams', { token: tokens.player });
  assert.equal(r.json.teams.length, 2);
  for (const t of r.json.teams) assert.equal(t.max_players, 7);
  const [tawasa, khalfat] = r.json.teams;
  assert.equal(tawasa.name_ar, 'فريق الطواسه');
  assert.equal(tawasa.player_count, 6);
  assert.equal(khalfat.name_ar, 'فريق الخلفات');
  assert.equal(khalfat.player_count, 5);
  assert.match(tawasa.logo_url, /placeholders\/tawasa\.svg/);
});

test('unauthenticated and player users cannot modify rosters', async () => {
  let r = await api('POST', '/teams/1/players', { body: newPlayer(30) });
  assert.equal(r.status, 401);
  r = await api('POST', '/teams/1/players', { token: tokens.player, body: newPlayer(30) });
  assert.equal(r.status, 403);
  r = await api('DELETE', '/players/1', { token: tokens.player });
  assert.equal(r.status, 403);
  r = await api('PUT', '/players/1', { token: tokens.player, body: { full_name_ar: 'x' } });
  assert.equal(r.status, 403);
  r = await api('POST', '/players/1/transfer', { token: tokens.player, body: { target_team_id: 2 } });
  assert.equal(r.status, 403);
  r = await api('POST', '/teams/1/logo', { token: tokens.player, form: logoForm(PNG, 'a.png', 'image/png') });
  assert.equal(r.status, 403);
  r = await api('GET', '/audit-logs', { token: tokens.player });
  assert.equal(r.status, 403);
});

test('backend enforces the 7-player limit per team independently', async () => {
  let r = await api('POST', '/teams/1/players', { token: tokens.coach, body: newPlayer(20) });
  assert.equal(r.status, 201);
  assert.equal(r.json.team.player_count, 7);
  assert.equal(r.json.team.is_full, true);

  r = await api('POST', '/teams/1/players', { token: tokens.admin, body: newPlayer(21) });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'TEAM_ROSTER_FULL');

  // Other team still has its own capacity
  r = await api('POST', '/teams/2/players', { token: tokens.admin, body: newPlayer(20) });
  assert.equal(r.status, 201);
  assert.equal(r.json.team.player_count, 6);
});

test('duplicate jersey numbers rejected and profiles can be edited (coach scoped to own team)', async () => {
  let r = await api('POST', '/teams/2/players', { token: tokens.admin, body: newPlayer(20) });
  assert.equal(r.status, 409);
  const team = await api('GET', '/teams/2', { token: tokens.admin });
  const p = team.json.players[0];

  // Coach assigned to team 1 CANNOT edit team 2 players
  r = await api('PUT', `/players/${p.id}`, { token: tokens.coach, body: { full_name_en: 'Blocked' } });
  assert.equal(r.status, 403);
  assert.equal(r.json.error, 'TEAM_ACCESS_DENIED');

  // Admin CAN edit any team's players
  r = await api('PUT', `/players/${p.id}`, { token: tokens.admin, body: { full_name_en: 'Edited Name', status: 'injured' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.player.full_name_en, 'Edited Name');
  assert.equal(r.json.player.status, 'injured');
});

test('transfers validate destination capacity', async () => {
  // Fill team 2 to 7
  let r = await api('POST', '/teams/2/players', { token: tokens.admin, body: newPlayer(22) });
  assert.equal(r.status, 201);
  assert.equal(r.json.team.player_count, 7);

  const t1 = await api('GET', '/teams/1', { token: tokens.coach });
  const mover = t1.json.players[0];
  r = await api('POST', `/players/${mover.id}/transfer`, { token: tokens.coach, body: { target_team_id: 2 } });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'DESTINATION_TEAM_FULL');

  // Free a slot in team 2, then transfer succeeds
  const t2 = await api('GET', '/teams/2', { token: tokens.admin });
  r = await api('DELETE', `/players/${t2.json.players.at(-1).id}`, { token: tokens.admin });
  assert.equal(r.status, 200);
  assert.equal(r.json.team.player_count, 6);

  r = await api('POST', `/players/${mover.id}/transfer`, { token: tokens.coach, body: { target_team_id: 2 } });
  assert.equal(r.status, 200);
  assert.equal(r.json.source_team.player_count, 6);
  assert.equal(r.json.target_team.player_count, 7);
});

test('database trigger blocks exceeding the limit even if API checks are bypassed', async () => {
  const { db } = createApp({ dbPath: ':memory:', uploadsDir });
  db.prepare("INSERT INTO players (team_id, full_name_ar, full_name_en, jersey_number, position) VALUES (1, 'a', 'a', 50, 'MID')").run();
  assert.throws(
    () => db.prepare("INSERT INTO players (team_id, full_name_ar, full_name_en, jersey_number, position) VALUES (1, 'b', 'b', 51, 'MID')").run(),
    /TEAM_ROSTER_FULL/
  );
});

test('logo upload, replace, invalid format, remove', async () => {
  let r = await api('POST', '/teams/1/logo', { token: tokens.coach, form: logoForm(PNG, 'logo.png', 'image/png') });
  assert.equal(r.status, 200);
  assert.equal(r.json.team.has_custom_logo, true);
  const firstUrl = r.json.team.logo_url;
  const img = await fetch(base.replace('/api', '') + firstUrl);
  assert.equal(img.status, 200);

  r = await api('POST', '/teams/1/logo', { token: tokens.admin, form: logoForm(JPG, 'logo.jpg', 'image/jpeg') });
  assert.equal(r.status, 200);
  assert.match(r.json.team.logo_url, /\.jpg$/);
  assert.notEqual(r.json.team.logo_url, firstUrl);
  assert.equal(fs.readdirSync(uploadsDir).length, 1, 'old logo file is deleted on replace');

  // Disguised file (wrong magic bytes) is rejected
  r = await api('POST', '/teams/1/logo', {
    token: tokens.admin,
    form: logoForm(Buffer.from('<svg onload=alert(1)></svg>'), 'evil.png', 'image/png')
  });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'INVALID_IMAGE_FORMAT');

  r = await api('DELETE', '/teams/1/logo', { token: tokens.coach });
  assert.equal(r.status, 200);
  assert.equal(r.json.team.has_custom_logo, false);
  assert.match(r.json.team.logo_url, /placeholders/);
  assert.equal(fs.readdirSync(uploadsDir).length, 0);
});

test('audit log records roster and logo changes with user and timestamp', async () => {
  const r = await api('GET', '/audit-logs', { token: tokens.admin });
  assert.equal(r.status, 200);
  const actions = r.json.logs.map((l) => l.action);
  for (const a of ['player_added', 'player_updated', 'player_removed', 'player_transferred', 'logo_uploaded', 'logo_replaced', 'logo_removed']) {
    assert.ok(actions.includes(a), `missing audit action ${a}`);
  }
  for (const l of r.json.logs) {
    assert.ok(l.performed_by_name);
    assert.ok(l.performed_by_role);
    assert.ok(l.created_at);
  }
  const logoOnly = await api('GET', '/audit-logs?entity_type=logo', { token: tokens.coach });
  assert.ok(logoOnly.json.logs.every((l) => l.entity_type === 'logo'));
});

test('match and announcement endpoints include team logos (requires auth)', async () => {
  assert.equal((await api('GET', '/matches')).status, 401);
  assert.equal((await api('GET', '/announcements')).status, 401);
  const m = await api('GET', '/matches', { token: tokens.player });
  assert.ok(m.json.matches[0].home_team.logo_url);
  const d = await api('GET', `/matches/${m.json.matches[0].id}`, { token: tokens.player });
  assert.ok(d.json.match.away_team.logo_url);
  assert.ok(Array.isArray(d.json.lineups.home));
  const a = await api('GET', '/announcements', { token: tokens.player });
  assert.ok(a.json.announcements.some((x) => x.team && x.team.logo_url));
});

test('admin and coach can edit team names and coach names while players cannot', async () => {
  assert.equal(
    (await api('PUT', '/teams/1', { token: tokens.player, body: { name_ar: 'اسم جديد', coach_name_ar: 'مدرب جديد' } })).status,
    403
  );
  assert.equal(
    (await api('PUT', '/teams/1', { token: tokens.admin, body: { name_ar: '  ', coach_name_ar: 'مدرب' } })).status,
    400
  );

  const upd = await api('PUT', '/teams/1', {
    token: tokens.admin,
    body: {
      name_ar: 'فريق الصقور',
      name_en: 'Al-Suqoor FC',
      coach_name_ar: 'المدرب ماجد السبيعي',
      coach_name_en: 'Coach Majed Al-Subaie'
    }
  });
  assert.equal(upd.status, 200);
  assert.equal(upd.json.team.name_ar, 'فريق الصقور');
  assert.equal(upd.json.team.coach_name_ar, 'المدرب ماجد السبيعي');

  // Reflected in matches and audit log as well
  const matches = await api('GET', '/matches', { token: tokens.player });
  assert.ok(matches.json.matches.some((m) => m.home_team.name_ar === 'فريق الصقور' || m.away_team.name_ar === 'فريق الصقور'));

  const logs = await api('GET', '/audit-logs', { token: tokens.admin });
  assert.ok(logs.json.logs.some((l) => l.action === 'team_updated'));
});
