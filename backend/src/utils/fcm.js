import crypto from 'node:crypto';
import fs from 'node:fs';

// Firebase Cloud Messaging HTTP v1 API dispatcher (zero external packages).
// Configure FCM_SERVICE_ACCOUNT_JSON (inline JSON string) OR FCM_SERVICE_ACCOUNT_PATH (path to JSON key file).

let cachedAccessToken = null;
let cachedTokenExpiry = 0;

function base64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function loadServiceAccount() {
  if (process.env.FCM_SERVICE_ACCOUNT_JSON) {
    return JSON.parse(process.env.FCM_SERVICE_ACCOUNT_JSON);
  }
  if (process.env.FCM_SERVICE_ACCOUNT_PATH && fs.existsSync(process.env.FCM_SERVICE_ACCOUNT_PATH)) {
    return JSON.parse(fs.readFileSync(process.env.FCM_SERVICE_ACCOUNT_PATH, 'utf8'));
  }
  return null;
}

async function getAccessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedAccessToken && now < cachedTokenExpiry - 60) {
    return cachedAccessToken;
  }
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64Url(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600
    })
  );
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const signature = signer
    .sign(sa.private_key, 'base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${header}.${claim}.${signature}`
    })
  });
  if (!res.ok) {
    throw new Error(`OAuth token exchange failed: ${res.status}`);
  }
  const data = await res.json();
  cachedAccessToken = data.access_token;
  cachedTokenExpiry = now + (Number(data.expires_in) || 3600);
  return cachedAccessToken;
}

export function ensureDeviceTokenTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS device_tokens (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      platform TEXT NOT NULL DEFAULT 'android',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_device_tokens_user ON device_tokens(user_id);
  `);
}

export function registerDeviceToken(db, userId, token, platform = 'android') {
  const clean = String(token || '').trim();
  if (!clean || clean.length > 512) return false;
  ensureDeviceTokenTable(db);
  db.prepare(`
    INSERT INTO device_tokens (token, user_id, platform, updated_at)
    VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(token) DO UPDATE SET
      user_id = excluded.user_id,
      platform = excluded.platform,
      updated_at = datetime('now')
  `).run(clean, userId, String(platform || 'android').slice(0, 20));
  return true;
}

export function removeDeviceToken(db, userId, token) {
  ensureDeviceTokenTable(db);
  const res = db
    .prepare('DELETE FROM device_tokens WHERE token = ? AND user_id = ?')
    .run(String(token || '').trim(), userId);
  return res.changes > 0;
}

export async function sendPushToUsers(db, userIds, { title, body, data = {} }) {
  const sa = loadServiceAccount();
  if (!sa?.project_id || !sa?.client_email || !sa?.private_key || !userIds?.length) {
    return { sent: 0, skipped: true };
  }

  ensureDeviceTokenTable(db);
  const placeholders = userIds.map(() => '?').join(',');
  const tokens = db
    .prepare(`SELECT token FROM device_tokens WHERE user_id IN (${placeholders})`)
    .all(...userIds)
    .map((r) => r.token);

  if (!tokens.length) return { sent: 0, skipped: false };

  try {
    const accessToken = await getAccessToken(sa);
    const endpoint = `https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`;
    const stringData = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v ?? '')]));

    let sent = 0;
    for (const token of tokens) {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`
        },
        body: JSON.stringify({
          message: {
            token,
            notification: {
              title: String(title || '').slice(0, 120),
              body: String(body || '').slice(0, 300)
            },
            data: stringData,
            android: { priority: 'HIGH' }
          }
        })
      });
      if (res.ok) sent++;
    }
    return { sent };
  } catch (err) {
    console.error('FCM v1 push error:', err.message);
    return { sent: 0, error: err.message };
  }
}
