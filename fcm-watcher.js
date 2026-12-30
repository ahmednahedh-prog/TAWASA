import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Zero-dependency Firestore -> FCM HTTP v1 Push Watcher
// Watches `notifications` and `chat_messages` in Cloud Firestore and sends
// lock-screen Web Push notifications to all registered `users/{uid}.fcm_tokens`.
//
// Usage:
//   1. Download Service Account JSON from Firebase Console:
//      Project Settings -> Service accounts -> Generate new private key
//   2. Save it as `backend/service-account.json` (git-ignored)
//      OR set env `FCM_SERVICE_ACCOUNT_PATH` / `FCM_SERVICE_ACCOUNT_JSON`.
//   3. Run: npm.cmd --prefix backend run fcm:watch

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SA_PATH = path.resolve(__dirname, '..', 'service-account.json');
const STATE_PATH = path.resolve(__dirname, '..', 'data', 'fcm-state.json');
const POLL_MS = Math.max(2000, Number(process.env.FCM_POLL_MS) || 5000);
const APP_URL = process.env.TAWASA_APP_URL || 'https://tawasa-matches.web.app';

let cachedToken = null;
let cachedTokenExp = 0;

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
  const filePath = process.env.FCM_SERVICE_ACCOUNT_PATH || DEFAULT_SA_PATH;
  if (fs.existsSync(filePath)) {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }
  // Auto-detect downloaded Firebase Admin SDK JSON key inside backend/
  const backendDir = path.resolve(__dirname, '..');
  if (fs.existsSync(backendDir)) {
    const match = fs.readdirSync(backendDir).find((name) => name.includes('firebase-adminsdk') && name.endsWith('.json'));
    if (match) {
      return JSON.parse(fs.readFileSync(path.join(backendDir, match), 'utf8'));
    }
  }
  return null;
}

async function getAccessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && now < cachedTokenExp - 60) return cachedToken;

  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64Url(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging',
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
    throw new Error(`OAuth token exchange failed (${res.status}): ${await res.text()}`);
  }
  const data = await res.json();
  cachedToken = data.access_token;
  cachedTokenExp = now + (Number(data.expires_in) || 3600);
  return cachedToken;
}

function fromFirestoreValue(v) {
  if (!v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFirestoreValue);
  if ('mapValue' in v) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) {
      out[k] = fromFirestoreValue(val);
    }
    return out;
  }
  return null;
}

function parseDoc(doc) {
  const parts = String(doc.name || '').split('/');
  const id = parts[parts.length - 1];
  const data = {};
  for (const [k, v] of Object.entries(doc.fields || {})) {
    data[k] = fromFirestoreValue(v);
  }
  return { id, ...data };
}

async function listCollection(sa, accessToken, collection, pageSize = 100) {
  const url = `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents/${collection}?pageSize=${pageSize}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (!res.ok) {
    throw new Error(`Firestore list ${collection} failed (${res.status}): ${await res.text()}`);
  }
  const json = await res.json();
  return (json.documents || []).map(parseDoc);
}

function loadState() {
  try {
    if (fs.existsSync(STATE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
      return {
        initialized: true,
        seenNotifications: new Set(raw.seenNotifications || []),
        seenMessages: new Set(raw.seenMessages || [])
      };
    }
  } catch { /* ignore */ }
  return {
    initialized: false,
    seenNotifications: new Set(),
    seenMessages: new Set()
  };
}

function saveState(state) {
  try {
    fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
    fs.writeFileSync(
      STATE_PATH,
      JSON.stringify({
        seenNotifications: Array.from(state.seenNotifications).slice(-500),
        seenMessages: Array.from(state.seenMessages).slice(-500),
        updated_at: new Date().toISOString()
      }),
      'utf8'
    );
  } catch (err) {
    console.warn('Could not persist fcm-state.json:', err.message);
  }
}

async function sendFcmWebPush(sa, accessToken, token, { title, body, tag = 'tawasa-push', url = '/' }) {
  const endpoint = `https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`;
  const cleanTitle = String(title || 'تطبيق إدارة المباريات').slice(0, 120);
  const cleanBody = String(body || '').slice(0, 240);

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
          title: cleanTitle,
          body: cleanBody
        },
        data: {
          title: cleanTitle,
          body: cleanBody,
          tag,
          url
        },
        webpush: {
          headers: { Urgency: 'high' },
          notification: {
            title: cleanTitle,
            body: cleanBody,
            icon: '/images/icon-192.png',
            badge: '/images/icon-192.png',
            dir: 'rtl',
            lang: 'ar',
            tag,
            renotify: true
          },
          fcm_options: {
            link: APP_URL
          }
        },
        android: {
          priority: 'HIGH'
        }
      }
    })
  });

  if (!res.ok) {
    const text = await res.text();
    if (!text.includes('UNREGISTERED') && !text.includes('NOT_FOUND')) {
      console.warn(`FCM send failed (${res.status}):`, text.slice(0, 200));
    }
    return false;
  }
  return true;
}

function stripRoleSuffix(name) {
  return String(name || '').replace(/\s*\((مدير النظام|مدرب|لاعب)\)\s*$/, '').trim();
}

async function main() {
  const sa = loadServiceAccount();
  if (!sa?.project_id || !sa?.client_email || !sa?.private_key) {
    console.error('❌ Missing Firebase Service Account JSON.');
    console.error(`   Place it at: ${DEFAULT_SA_PATH}`);
    console.error('   Or set FCM_SERVICE_ACCOUNT_PATH / FCM_SERVICE_ACCOUNT_JSON environment variable.');
    console.error('   Download it from: Firebase Console -> Project Settings -> Service accounts -> Generate new private key');
    process.exit(1);
  }

  console.log(`✅ TAWASA FCM Watcher started for project "${sa.project_id}" (poll every ${POLL_MS / 1000}s)`);
  const state = loadState();
  let busy = false;

  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const accessToken = await getAccessToken(sa);
      const [users, notifications, messages] = await Promise.all([
        listCollection(sa, accessToken, 'users', 200),
        listCollection(sa, accessToken, 'notifications', 100),
        listCollection(sa, accessToken, 'chat_messages', 100)
      ]);

      // First run: mark existing records as seen so we don't blast old history
      if (!state.initialized) {
        for (const n of notifications) state.seenNotifications.add(n.id);
        for (const m of messages) state.seenMessages.add(m.id);
        state.initialized = true;
        saveState(state);
        console.log(`ℹ️ Indexed ${notifications.length} notifications & ${messages.length} chat messages. Listening for new events...`);
        return;
      }

      const userById = new Map(users.map((u) => [String(u.id), u]));
      let dirty = false;

      // 1. New notifications -> send to target user's fcm_tokens
      for (const n of notifications) {
        if (state.seenNotifications.has(n.id)) continue;
        state.seenNotifications.add(n.id);
        dirty = true;

        const targetUser = userById.get(String(n.user_id || ''));
        const tokens = Array.isArray(targetUser?.fcm_tokens) ? targetUser.fcm_tokens.filter(Boolean) : [];
        if (!tokens.length) continue;

        let sent = 0;
        for (const token of new Set(tokens)) {
          const ok = await sendFcmWebPush(sa, accessToken, token, {
            title: n.title_ar || n.title_en || 'إشعار جديد',
            body: n.body_ar || n.body_en || '',
            tag: `notif-${n.id}`,
            url: '/'
          });
          if (ok) sent++;
        }
        if (sent > 0) console.log(`🔔 Sent notification push "${n.title_ar || n.id}" -> ${sent} device(s)`);
      }

      // 2. New chat messages -> send to all other users with fcm_tokens
      for (const m of messages) {
        if (state.seenMessages.has(m.id)) continue;
        state.seenMessages.add(m.id);
        dirty = true;

        const senderId = String(m.user_id || '');
        const sender = userById.get(senderId);
        const senderName = stripRoleSuffix(sender?.full_name_ar || sender?.username || 'لاعب');
        const preview = m.body ? String(m.body).slice(0, 140) : (m.image_url ? '📷 أرسل صورة' : 'رسالة جديدة');

        const targetTokens = new Set();
        for (const u of users) {
          if (String(u.id) === senderId) continue;
          if (!Array.isArray(u.fcm_tokens)) continue;
          for (const tk of u.fcm_tokens) {
            if (tk) targetTokens.add(tk);
          }
        }
        if (!targetTokens.size) continue;

        let sent = 0;
        for (const token of targetTokens) {
          const ok = await sendFcmWebPush(sa, accessToken, token, {
            title: `💬 ${senderName}`,
            body: preview,
            tag: 'tawasa-chat',
            url: '/'
          });
          if (ok) sent++;
        }
        if (sent > 0) console.log(`💬 Sent chat push from "${senderName}" -> ${sent} device(s)`);
      }

      if (dirty) saveState(state);
    } catch (err) {
      console.error('Watcher tick error:', err.message);
    } finally {
      busy = false;
    }
  };

  const once = process.argv.includes('--once');
  await tick();
  if (once) {
    process.exit(0);
  }
  setInterval(tick, POLL_MS);
}

main().catch((err) => {
  console.error('Fatal FCM Watcher error:', err);
  process.exit(1);
});
