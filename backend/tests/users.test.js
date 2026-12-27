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

before(async () => {
  uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawasa-users-'));
  const { app } = createApp({ dbPath: ':memory:', uploadsDir });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
  for (const [u, p] of [['admin', 'admin123'], ['coach', 'coach123'], ['player', 'player123']]) {
    tok[u] = (await api('POST', '/auth/login', { body: { username: u, password: p } })).json.token;
  }
});

after(() => {
  server.closeAllConnections?.();
  server.close();
  fs.rmSync(uploadsDir, { recursive: true, force: true });
});

test('strict auth gate: unauthenticated users cannot access any app endpoints', async () => {
  for (const p of ['/teams', '/teams/1', '/matches', '/matches/1', '/announcements', '/notifications', '/users', '/chat/rooms']) {
    const r = await api('GET', p);
    assert.equal(r.status, 401, `expected 401 on ${p}`);
  }
});

test('only admin can manage users', async () => {
  assert.equal((await api('GET', '/users', { token: tok.coach })).status, 403);
  assert.equal((await api('GET', '/users', { token: tok.player })).status, 403);
  assert.equal((await api('POST', '/users', { token: tok.coach, body: { username: 'u1', password: '1234', full_name_ar: 'تجربة' } })).status, 403);

  const list = await api('GET', '/users', { token: tok.admin });
  assert.equal(list.status, 200);
  assert.ok(list.json.users.length >= 6);
  assert.ok(list.json.users.every((u) => !('password_hash' in u)));
});

test('admin creates user with username & password, user logs in, password reset & deletion revoke old token', async () => {
  // Validation checks
  assert.equal((await api('POST', '/users', { token: tok.admin, body: { username: 'a b', password: '1234', full_name_ar: 'س' } })).status, 400);
  assert.equal((await api('POST', '/users', { token: tok.admin, body: { username: 'validuser', password: '12', full_name_ar: 'س' } })).status, 400);
  assert.equal((await api('POST', '/users', { token: tok.admin, body: { username: 'ADMIN', password: '1234', full_name_ar: 'س' } })).status, 409);

  // Create new player user for team 1
  const created = await api('POST', '/users', {
    token: tok.admin,
    body: {
      username: 'ahmed10',
      password: 'secret99',
      full_name_ar: 'أحمد الدوسري',
      role: 'player',
      team_id: 1
    }
  });
  assert.equal(created.status, 201);
  const newUserId = created.json.user.id;

  // Wrong password rejected
  assert.equal((await api('POST', '/auth/login', { body: { username: 'ahmed10', password: 'wrong' } })).status, 401);

  // Correct credentials succeed
  const login1 = await api('POST', '/auth/login', { body: { username: 'ahmed10', password: 'secret99' } });
  assert.equal(login1.status, 200);
  const ahmedToken = login1.json.token;

  // Can now access app data & general chat
  assert.equal((await api('GET', '/teams', { token: ahmedToken })).status, 200);
  const rooms = await api('GET', '/chat/rooms', { token: ahmedToken });
  assert.deepEqual(rooms.json.rooms.map((r) => r.id), ['general']);

  // Admin resets ahmed10's password -> old token is immediately invalidated!
  const reset = await api('PUT', `/users/${newUserId}`, {
    token: tok.admin,
    body: { password: 'newpass88', team_id: 2 }
  });
  assert.equal(reset.status, 200);
  assert.equal((await api('GET', '/teams', { token: ahmedToken })).status, 401);
  assert.equal((await api('GET', '/chat/rooms', { token: ahmedToken })).status, 401);

  // Re-login with new password works and reflects updated team_id = 2
  const login2 = await api('POST', '/auth/login', { body: { username: 'ahmed10', password: 'newpass88' } });
  assert.equal(login2.status, 200);
  const ahmedToken2 = login2.json.token;
  assert.deepEqual((await api('GET', '/chat/rooms', { token: ahmedToken2 })).json.rooms.map((r) => r.id), ['general']);

  // Admin cannot delete their own active account
  const me = await api('GET', '/auth/me', { token: tok.admin });
  assert.equal((await api('DELETE', `/users/${me.json.user.id}`, { token: tok.admin })).status, 400);

  // Admin deletes ahmed10 -> active session immediately revoked and login blocked
  const del = await api('DELETE', `/users/${newUserId}`, { token: tok.admin });
  assert.equal(del.status, 200);
  assert.equal((await api('GET', '/teams', { token: ahmedToken2 })).status, 401);
  assert.equal((await api('POST', '/auth/login', { body: { username: 'ahmed10', password: 'newpass88' } })).status, 401);
});

test('first-time login user chooses team, joins 7-player roster & chat, and cannot re-choose or join full team', async () => {
  // Admin creates player Mohammed without assigning a team
  const created = await api('POST', '/users', {
    token: tok.admin,
    body: {
      username: 'mohammed',
      password: 'moh123',
      full_name_ar: 'محمد الشهري',
      role: 'player'
    }
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.user.has_chosen_team, false);
  assert.equal(created.json.user.team_id, null);

  // Mohammed logs in for the first time -> has_chosen_team is false
  const loginRes = await api('POST', '/auth/login', { body: { username: 'mohammed', password: 'moh123' } });
  assert.equal(loginRes.status, 200);
  assert.equal(loginRes.json.user.has_chosen_team, false);
  const mohToken = loginRes.json.token;

  // Fill team 1 (currently 6/7) to 7/7 first to verify Mohammed cannot pick a full team
  await api('POST', '/teams/1/players', {
    token: tok.admin,
    body: { full_name_ar: 'لاعب سابع', jersey_number: 77, position: 'DEF' }
  });
  const fullAttempt = await api('POST', '/auth/choose-team', {
    token: mohToken,
    body: { team_id: 1, position: 'FWD', jersey_number: 99 }
  });
  assert.equal(fullAttempt.status, 400);
  assert.equal(fullAttempt.json.error, 'TEAM_ROSTER_FULL');

  // Mohammed chooses team 2 (currently 5/7) -> joins roster (becomes 6/7) & team-2 chat
  const joinRes = await api('POST', '/auth/choose-team', {
    token: mohToken,
    body: { team_id: 2, position: 'FWD', jersey_number: 19 }
  });
  assert.equal(joinRes.status, 200);
  assert.equal(joinRes.json.user.has_chosen_team, true);
  assert.equal(joinRes.json.user.team_id, 2);
  assert.equal(joinRes.json.team.player_count, 6);

  // Cannot choose again after first-time selection
  const secondAttempt = await api('POST', '/auth/choose-team', {
    token: mohToken,
    body: { team_id: 2 }
  });
  assert.equal(secondAttempt.status, 400);
  assert.equal(secondAttempt.json.error, 'ALREADY_CHOSEN');

  // Mohammed accesses the single general chat room
  const rooms = await api('GET', '/chat/rooms', { token: mohToken });
  assert.deepEqual(rooms.json.rooms.map((r) => r.id), ['general']);
});
