import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Ultra-low-read Firestore -> FCM HTTP v1 Push Watcher (zero external dependencies)
// Optimized for Firebase Spark free tier (50,000 reads/day):
//   - Uses Firestore structuredQuery (orderBy desc, limit 5) instead of listing entire collections
//   - Caches `users` tokens for 30 minutes (or reloads only when a new event actually needs sending)
//   - At GitHub Actions cron (every 5 min): ~288 runs/day × ~10 reads ≈ ~2,880 reads/day (< 6% of free quota!)
//
// Usage:
//   - One-shot (GitHub Actions / cron): node backend/src/fcm-watcher.js --once
//   - Continuous daemon (local PC):     node backend/src/fcm-watcher.js

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SA_PATH = path.resolve(__dirname, '..', 'service-account.json');
const STATE_PATH = path.resolve(__dirname, '..', 'data', 'fcm-state.json');
const POLL_MS = Math.max(30000, Number(process.env.FCM_POLL_MS) || 60000);
const USERS_CACHE_MS = 30 * 60 * 1000;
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

async function listLatestDocs(sa, accessToken, collection, orderField, maxDocs = 5) {
  const url = `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents:runQuery`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: collection }],
        orderBy: [{ field: { fieldPath: orderField }, direction: 'DESCENDING' }],
        limit: maxDocs
      }
    })
  });
  if (!res.ok) {
    throw new Error(`Firestore query ${collection} failed (${res.status}): ${await res.text()}`);
  }
  const rows = await res.json();
  return rows.filter((r) => r.document).map((r) => parseDoc(r.document));
}

async function listUsers(sa, accessToken) {
  const url = `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents/users?pageSize=200`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (!res.ok) {
    throw new Error(`Firestore list users failed (${res.status}): ${await res.text()}`);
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
    process.exit(1);
  }

  console.log(`✅ TAWASA FCM Watcher (ultra-low-read mode) started for "${sa.project_id}"`);
  const state = loadState();
  let busy = false;
  let cachedUsers = [];
  let cachedUsersAt = 0;

  const ensureUsers = async (accessToken) => {
    if (!cachedUsers.length || Date.now() - cachedUsersAt > USERS_CACHE_MS) {
      cachedUsers = await listUsers(sa, accessToken);
      cachedUsersAt = Date.now();
    }
    return cachedUsers;
  };

  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const accessToken = await getAccessToken(sa);
      // Only fetch the latest 5 docs from each collection (~10 reads per check instead of 400!)
      const [notifications, messages] = await Promise.all([
        listLatestDocs(sa, accessToken, 'notifications', 'created_at', 5),
        listLatestDocs(sa, accessToken, 'chat_messages', 'ts', 5)
      ]);

      if (!state.initialized) {
        for (const n of notifications) state.seenNotifications.add(n.id);
        for (const m of messages) state.seenMessages.add(m.id);
        state.initialized = true;
        saveState(state);
        console.log(`ℹ️ Indexed latest ${notifications.length} notifications & ${messages.length} chat messages.`);
        return;
      }

      const newNotifs = notifications.filter((n) => !state.seenNotifications.has(n.id));
      const newMsgs = messages.filter((m) => !state.seenMessages.has(m.id));
      if (!newNotifs.length && !newMsgs.length) {
        return; // Zero extra reads when nothing is new!
      }

      const users = await ensureUsers(accessToken);
      const userById = new Map(users.map((u) => [String(u.id), u]));

      for (const n of newNotifs) {
        state.seenNotifications.add(n.id);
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
        if (sent > 0) console.log(`🔔 Sent notification "${n.title_ar || n.id}" -> ${sent} device(s)`);
      }

      for (const m of newMsgs) {
        state.seenMessages.add(m.id);
        const senderId = String(m.user_id || '');
        const sender = userById.get(senderId);
        const senderName = stripRoleSuffix(sender?.full_name_ar || sender?.username || 'لاعب');
        const preview = m.body ? String(m.body).slice(0, 140) : (m.image_url ? '📷 أرسل صورة' : 'رسالة جديدة');

        const targetTokens = new Set();
        for (const u of users) {
          if (String(u.id) === senderId) continue;
          if (!Array.isArray(u.fcm_tokens)) continue;
          for (const tk of u.fcm_tokens) if (tk) targetTokens.add(tk);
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

      saveState(state);
    } catch (err) {
      console.error('Watcher tick error:', err.message);
    } finally {
      busy = false;
    }
  };

  const once = process.argv.includes('--once');
  await tick();
  if (once) process.exit(0);
  setInterval(tick, POLL_MS);
}

main().catch((err) => {
  console.error('Fatal FCM Watcher error:', err);
  process.exit(1);
});
