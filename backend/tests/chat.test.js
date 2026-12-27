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
  uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tawasa-chat-'));
  const { app } = createApp({ dbPath: ':memory:', uploadsDir });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
  for (const [u, p] of [['admin', 'admin123'], ['coach', 'coach123'], ['player', 'player123'], ['player2', 'player123'], ['player3', 'player123']]) {
    tok[u] = (await api('POST', '/auth/login', { body: { username: u, password: p } })).json.token;
  }
});

after(() => {
  server.closeAllConnections?.();
  server.close();
  fs.rmSync(uploadsDir, { recursive: true, force: true });
  fs.rmSync(`${uploadsDir}-avatars`, { recursive: true, force: true });
});

const MINI_PNG = Buffer.from(
  '89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D4944415478DA63F8FFFF3F0005FE02FEA7D6A4DF0000000049454E44AE426082',
  'hex'
);

test('user can upload, replace, and delete their profile picture and it appears on chat messages', async () => {
  const badFd = new FormData();
  badFd.append('avatar', new Blob([Buffer.from('not-an-image')], { type: 'image/png' }), 'fake.png');
  const badRes = await fetch(`${base}/auth/avatar`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tok.player}` },
    body: badFd
  });
  assert.equal(badRes.status, 400);

  const fd = new FormData();
  fd.append('avatar', new Blob([MINI_PNG], { type: 'image/png' }), 'me.png');
  const upRes = await fetch(`${base}/auth/avatar`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tok.player}` },
    body: fd
  });
  assert.equal(upRes.status, 200);
  const upJson = await upRes.json();
  assert.match(upJson.user.avatar_url, /^\/api\/uploads\/avatars\/avatar-.*\.png$/);

  const imgFetch = await fetch(base.replace('/api', '') + upJson.user.avatar_url);
  assert.equal(imgFetch.status, 200);

  const msgRes = await api('POST', '/chat/rooms/general/messages', {
    token: tok.player,
    body: { body: 'رسالة مع صورتي الشخصية' }
  });
  assert.equal(msgRes.status, 201);
  assert.equal(msgRes.json.message.user.avatar_url, upJson.user.avatar_url);

  const delRes = await api('DELETE', '/auth/avatar', { token: tok.player });
  assert.equal(delRes.status, 200);
  assert.equal(delRes.json.user.avatar_url, null);
});

test('chat requires authentication', async () => {
  assert.equal((await api('GET', '/chat/rooms')).status, 401);
  assert.equal((await api('POST', '/chat/rooms/general/messages', { body: { body: 'hi' } })).status, 401);
});

test('only the general chat room is enabled and team rooms are disabled', async () => {
  for (const u of ['player', 'player3', 'admin']) {
    const res = await api('GET', '/chat/rooms', { token: tok[u] });
    assert.deepEqual(res.json.rooms.map((r) => r.id), ['general']);
  }
  assert.equal((await api('GET', '/chat/rooms/team-1/messages', { token: tok.player })).status, 403);
  assert.equal((await api('POST', '/chat/rooms/team-1/messages', { token: tok.admin, body: { body: 'x' } })).status, 403);
  assert.equal((await api('GET', '/chat/rooms/team-2/messages', { token: tok.player3 })).status, 403);
});

test('players from all teams talk together in general chat', async () => {
  let r = await api('POST', '/chat/rooms/general/messages', { token: tok.player, body: { body: 'السلام عليكم يا شباب' } });
  assert.equal(r.status, 201);
  r = await api('POST', '/chat/rooms/general/messages', { token: tok.player2, body: { body: 'وعليكم السلام' } });
  assert.equal(r.status, 201);
  r = await api('POST', '/chat/rooms/general/messages', { token: tok.player3, body: { body: 'بالتوفيق للجميع' } });
  assert.equal(r.status, 201);
  const list = await api('GET', '/chat/rooms/general/messages', { token: tok.player });
  const bodies = list.json.messages.map((m) => m.body);
  assert.ok(bodies.includes('السلام عليكم يا شباب'));
  assert.ok(bodies.includes('وعليكم السلام'));
  assert.ok(bodies.includes('بالتوفيق للجميع'));
});

test('message validation and rate limit', async () => {
  assert.equal((await api('POST', '/chat/rooms/general/messages', { token: tok.admin, body: { body: '   ' } })).status, 400);
  assert.equal((await api('POST', '/chat/rooms/general/messages', { token: tok.admin, body: { body: 'a'.repeat(1001) } })).status, 400);
  let last;
  for (let i = 0; i < 9; i++) last = await api('POST', '/chat/rooms/general/messages', { token: tok.admin, body: { body: `m${i}` } });
  assert.equal(last.status, 429);
});

test('delete permissions: owner and moderators only', async () => {
  const msgs = (await api('GET', '/chat/rooms/general/messages', { token: tok.player })).json.messages;
  const fromPlayer2 = msgs.find((m) => !m.deleted && m.user.full_name_en.startsWith('Naif'));
  assert.equal((await api('DELETE', `/chat/messages/${fromPlayer2.id}`, { token: tok.player })).status, 403);
  assert.equal((await api('DELETE', `/chat/messages/${fromPlayer2.id}`, { token: tok.player2 })).status, 200);
  const fromPlayer3 = msgs.find((m) => !m.deleted && m.user.full_name_en.startsWith('Majed'));
  assert.equal((await api('DELETE', `/chat/messages/${fromPlayer3.id}`, { token: tok.coach })).status, 200);
});

test('live stream delivers general chat messages and unread counters + typing events work', async () => {
  await api('POST', '/chat/rooms/general/read', { token: tok.player3 });
  await api('POST', '/chat/rooms/general/messages', { token: tok.player, body: { body: 'رسالة جديدة 1' } });
  await api('POST', '/chat/rooms/general/messages', { token: tok.player, body: { body: 'رسالة جديدة 2' } });

  const beforeOpen = await api('GET', '/chat/rooms', { token: tok.player3 });
  assert.equal(beforeOpen.json.rooms[0].unread_count, 2);

  await api('GET', '/chat/rooms/general/messages', { token: tok.player3 });
  const afterOpen = await api('GET', '/chat/rooms', { token: tok.player3 });
  assert.equal(afterOpen.json.rooms[0].unread_count, 0);

  const ctrl = new AbortController();
  try {
    const res = await fetch(`${base}/chat/stream?token=${tok.player3}`, { signal: ctrl.signal });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    await api('POST', '/chat/rooms/general/typing', { token: tok.player2 });
    await api('POST', '/chat/rooms/general/messages', { token: tok.player2, body: { body: 'hello everyone' } });
    let buf = '';
    while (!buf.includes('hello everyone')) buf += dec.decode((await reader.read()).value);
    assert.match(buf, /event: typing/);
    assert.match(buf, /event: message/);
  } finally {
    ctrl.abort();
  }
  assert.equal((await fetch(`${base}/chat/stream?token=bad`)).status, 401);
});
