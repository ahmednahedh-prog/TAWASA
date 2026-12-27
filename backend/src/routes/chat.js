import { Router } from 'express';
import { EventEmitter } from 'node:events';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { verifyToken } from '../auth.js';
import { validateImageMagicBytes, deleteLogoFile } from '../utils/logoStorage.js';

const MAX_LEN = 1000;
const MAX_CHAT_IMAGE_BYTES = 4 * 1024 * 1024; // 4 MB
const RATE_WINDOW_MS = 10_000;
const RATE_MAX = 8; // max messages per user per 10s
const ALLOWED_REACTIONS = ['👍', '❤️', '⚽', '🔥', '😂'];

const err = (res, status, error, ar, en) => res.status(status).json({ error, message_ar: ar, message_en: en });

export function createChatRouter(db, sharedBus, chatUploadsDir) {
  const router = Router();
  const bus = sharedBus || new EventEmitter();
  bus.setMaxListeners(0);
  const recent = new Map();
  const imgUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_CHAT_IMAGE_BYTES }
  });

  function loadUser(token) {
    const payload = verifyToken(token);
    if (!payload) return null;
    const u = db
      .prepare('SELECT id, username, password_hash, role, team_id, full_name_ar, full_name_en, avatar_filename FROM users WHERE id = ?')
      .get(payload.id);
    if (!u || (payload.pwd_fp && u.password_hash.slice(-12) !== payload.pwd_fp)) return null;
    return {
      id: u.id,
      username: u.username,
      role: u.role,
      team_id: u.team_id,
      avatar_url: u.avatar_filename ? `/api/uploads/avatars/${u.avatar_filename}` : null,
      full_name_ar: u.full_name_ar,
      full_name_en: u.full_name_en
    };
  }

  function auth(req, res, next) {
    const h = req.headers.authorization || '';
    const user = loadUser(h.startsWith('Bearer ') ? h.slice(7) : null);
    if (!user) return err(res, 401, 'UNAUTHORIZED', 'يرجى تسجيل الدخول للمتابعة.', 'Authentication required.');
    req.chatUser = user;
    next();
  }

  // Only the single General Chat room is enabled for all signed-in users
  function canAccess(user, room) {
    return Boolean(user) && room === 'general';
  }

  function markRoomRead(userId, room) {
    const latest = db.prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM chat_messages WHERE room = ?').get(room).max_id;
    db.prepare(`
      INSERT INTO chat_reads (user_id, room, last_read_id) VALUES (?, ?, ?)
      ON CONFLICT(user_id, room) DO UPDATE SET last_read_id = MAX(chat_reads.last_read_id, excluded.last_read_id)
    `).run(userId, room, latest);
  }

  function roomsFor(user) {
    const rooms = [{ id: 'general', type: 'general', team: null }];
    return rooms.map((r) => {
      const last = db
        .prepare(`SELECT c.id, c.body, c.image_filename, c.created_at, c.deleted, u.full_name_ar, u.full_name_en FROM chat_messages c JOIN users u ON u.id = c.user_id WHERE c.room = ? ORDER BY c.id DESC LIMIT 1`)
        .get(r.id);
      const { cnt } = db.prepare('SELECT COUNT(*) AS cnt FROM chat_messages WHERE room = ? AND deleted = 0').get(r.id);
      const lastReadId =
        db.prepare('SELECT last_read_id FROM chat_reads WHERE user_id = ? AND room = ?').get(user.id, r.id)?.last_read_id ?? 0;
      const { unread } = db
        .prepare('SELECT COUNT(*) AS unread FROM chat_messages WHERE room = ? AND deleted = 0 AND id > ? AND user_id != ?')
        .get(r.id, lastReadId, user.id);
      return { ...r, last_message: last || null, message_count: cnt, unread_count: unread };
    });
  }

  const selectMsg = `
    SELECT c.*, u.full_name_ar, u.full_name_en, u.role, u.team_id, u.avatar_filename
    FROM chat_messages c
    JOIN users u ON u.id = c.user_id
  `;

  function formatMessage(row) {
    let reactions = {};
    try {
      reactions = row.reactions_json ? JSON.parse(row.reactions_json) : {};
    } catch {
      reactions = {};
    }

    let reply_to = null;
    if (row.reply_to_id) {
      const parent = db.prepare(`${selectMsg} WHERE c.id = ?`).get(row.reply_to_id);
      if (parent) {
        reply_to = {
          id: parent.id,
          body: parent.deleted ? '' : parent.body,
          has_image: Boolean(parent.image_filename && !parent.deleted),
          deleted: Boolean(parent.deleted),
          full_name_ar: parent.full_name_ar,
          full_name_en: parent.full_name_en
        };
      }
    }

    return {
      id: row.id,
      room: row.room,
      body: row.deleted ? '' : row.body,
      image_url: !row.deleted && row.image_filename ? `/api/uploads/chat/${row.image_filename}` : null,
      deleted: Boolean(row.deleted),
      edited_at: row.edited_at || null,
      reply_to_id: row.reply_to_id || null,
      reply_to,
      reactions,
      created_at: row.created_at,
      user: {
        id: row.user_id,
        full_name_ar: row.full_name_ar,
        full_name_en: row.full_name_en,
        role: row.role,
        team_id: row.team_id,
        avatar_url: row.avatar_filename ? `/api/uploads/avatars/${row.avatar_filename}` : null
      }
    };
  }

  router.get('/rooms', auth, (req, res) => res.json({ rooms: roomsFor(req.chatUser) }));

  router.get('/rooms/:room/messages', auth, (req, res) => {
    const { room } = req.params;
    if (!canAccess(req.chatUser, room)) {
      return err(res, 403, 'FORBIDDEN', 'لا يمكنك الوصول إلى هذه الغرفة.', 'You do not have access to this chat room.');
    }
    const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
    const rows = db
      .prepare(`${selectMsg} WHERE c.room = ? AND c.id < ? ORDER BY c.id DESC LIMIT 100`)
      .all(room, before)
      .reverse();
    markRoomRead(req.chatUser.id, room);
    res.json({ messages: rows.map(formatMessage) });
  });

  router.post('/rooms/:room/read', auth, (req, res) => {
    const { room } = req.params;
    if (!canAccess(req.chatUser, room)) {
      return err(res, 403, 'FORBIDDEN', 'لا يمكنك الوصول إلى هذه الغرفة.', 'You do not have access to this chat room.');
    }
    markRoomRead(req.chatUser.id, room);
    res.json({ ok: true });
  });

  router.post('/rooms/:room/typing', auth, (req, res) => {
    const { room } = req.params;
    const user = req.chatUser;
    if (!canAccess(user, room)) {
      return err(res, 403, 'FORBIDDEN', 'لا يمكنك الكتابة في هذه الغرفة.', 'You cannot post in this chat room.');
    }
    bus.emit('event', {
      type: 'typing',
      room,
      user: { id: user.id, full_name_ar: user.full_name_ar, full_name_en: user.full_name_en }
    });
    res.json({ ok: true });
  });

  // Supports JSON text messages AND multipart/form-data with optional image
  router.post(
    '/rooms/:room/messages',
    auth,
    (req, res, next) => {
      if ((req.headers['content-type'] || '').includes('multipart/form-data')) {
        imgUpload.single('image')(req, res, (e) => {
          if (e) {
            return err(res, 400, 'UPLOAD_ERROR', 'حجم الصورة كبير جداً (الحد الأقصى 4 ميجابايت).', 'Image exceeds 4MB limit.');
          }
          next();
        });
      } else {
        next();
      }
    },
    (req, res) => {
      const { room } = req.params;
      const user = req.chatUser;
      if (!canAccess(user, room)) {
        return err(res, 403, 'FORBIDDEN', 'لا يمكنك الكتابة في هذه الغرفة.', 'You cannot post in this chat room.');
      }

      const rawBody = String(req.body?.body ?? '').trim();
      const replyToId = req.body?.reply_to_id ? Number(req.body.reply_to_id) : null;
      let imageFilename = null;

      if (req.file?.buffer) {
        const check = validateImageMagicBytes(req.file.buffer);
        if (!check.valid) {
          return err(res, 400, 'INVALID_IMAGE_FORMAT', 'صيغة الصورة غير مدعومة (PNG أو JPG فقط).', 'Only PNG and JPG images are supported.');
        }
        if (chatUploadsDir) {
          fs.mkdirSync(chatUploadsDir, { recursive: true });
          imageFilename = `chat-${crypto.randomUUID()}${check.ext}`;
          fs.writeFileSync(path.join(chatUploadsDir, imageFilename), req.file.buffer);
        }
      }

      const body = rawBody || (imageFilename ? '📷 صورة' : '');
      if (!body) return err(res, 400, 'EMPTY_MESSAGE', 'لا يمكن إرسال رسالة فارغة.', 'Message cannot be empty.');
      if (body.length > MAX_LEN) {
        return err(res, 400, 'MESSAGE_TOO_LONG', `الحد الأقصى للرسالة ${MAX_LEN} حرف.`, `Message exceeds ${MAX_LEN} characters.`);
      }

      const now = Date.now();
      const stamps = (recent.get(user.id) || []).filter((t) => now - t < RATE_WINDOW_MS);
      if (stamps.length >= RATE_MAX) {
        return err(res, 429, 'RATE_LIMITED', 'أنت ترسل الرسائل بسرعة كبيرة، انتظر قليلاً.', 'You are sending messages too fast. Please wait a moment.');
      }
      stamps.push(now);
      recent.set(user.id, stamps);

      const id = Number(
        db
          .prepare('INSERT INTO chat_messages (room, user_id, body, reply_to_id, image_filename) VALUES (?, ?, ?, ?, ?)')
          .run(room, user.id, body, replyToId || null, imageFilename).lastInsertRowid
      );
      markRoomRead(user.id, room);
      const message = formatMessage(db.prepare(`${selectMsg} WHERE c.id = ?`).get(id));
      bus.emit('event', { type: 'message', message });
      res.status(201).json({ message });
    }
  );

  // Edit own message
  router.put('/messages/:id', auth, (req, res) => {
    const user = req.chatUser;
    const row = db.prepare(`${selectMsg} WHERE c.id = ?`).get(Number(req.params.id));
    if (!row || row.deleted) return err(res, 404, 'MESSAGE_NOT_FOUND', 'الرسالة غير موجودة.', 'Message not found.');
    if (row.user_id !== user.id) {
      return err(res, 403, 'FORBIDDEN', 'يمكنك تعديل رسائلك فقط.', 'You can only edit your own messages.');
    }
    const body = String(req.body?.body ?? '').trim();
    if (!body || body.length > MAX_LEN) {
      return err(res, 400, 'VALIDATION_ERROR', 'نص الرسالة غير صالح.', 'Invalid message body.');
    }
    db.prepare("UPDATE chat_messages SET body = ?, edited_at = datetime('now') WHERE id = ?").run(body, row.id);
    const message = formatMessage(db.prepare(`${selectMsg} WHERE c.id = ?`).get(row.id));
    bus.emit('event', { type: 'message_updated', message });
    res.json({ message });
  });

  // Toggle emoji reaction on a message
  router.post('/messages/:id/react', auth, (req, res) => {
    const user = req.chatUser;
    const emoji = String(req.body?.emoji || '');
    if (!ALLOWED_REACTIONS.includes(emoji)) {
      return err(res, 400, 'INVALID_REACTION', 'التفاعل غير مدعوم.', 'Unsupported reaction emoji.');
    }
    const row = db.prepare(`${selectMsg} WHERE c.id = ?`).get(Number(req.params.id));
    if (!row || row.deleted) return err(res, 404, 'MESSAGE_NOT_FOUND', 'الرسالة غير موجودة.', 'Message not found.');

    let reactions = {};
    try {
      reactions = row.reactions_json ? JSON.parse(row.reactions_json) : {};
    } catch {
      reactions = {};
    }
    const list = Array.isArray(reactions[emoji]) ? reactions[emoji] : [];
    if (list.includes(user.id)) {
      reactions[emoji] = list.filter((id) => id !== user.id);
      if (!reactions[emoji].length) delete reactions[emoji];
    } else {
      reactions[emoji] = [...list, user.id];
    }

    db.prepare('UPDATE chat_messages SET reactions_json = ? WHERE id = ?').run(JSON.stringify(reactions), row.id);
    const message = formatMessage(db.prepare(`${selectMsg} WHERE c.id = ?`).get(row.id));
    bus.emit('event', { type: 'message_updated', message });
    res.json({ message });
  });

  // Delete: author can delete own message; admin/coach can moderate
  router.delete('/messages/:id', auth, (req, res) => {
    const user = req.chatUser;
    const row = db.prepare(`${selectMsg} WHERE c.id = ?`).get(Number(req.params.id));
    if (!row || row.deleted) return err(res, 404, 'MESSAGE_NOT_FOUND', 'الرسالة غير موجودة.', 'Message not found.');
    const isOwner = row.user_id === user.id;
    const isModerator = ['admin', 'coach'].includes(user.role) && canAccess(user, row.room);
    if (!isOwner && !isModerator) {
      return err(res, 403, 'FORBIDDEN', 'لا يمكنك حذف هذه الرسالة.', 'You cannot delete this message.');
    }
    db.prepare('UPDATE chat_messages SET deleted = 1, deleted_by_user_id = ?, image_filename = NULL WHERE id = ?').run(user.id, row.id);
    if (row.image_filename && chatUploadsDir) {
      deleteLogoFile(chatUploadsDir, row.image_filename);
    }
    const message = formatMessage({ ...row, deleted: 1, image_filename: null });
    bus.emit('event', { type: 'deleted', message });
    res.json({ message, message_ar: 'تم حذف الرسالة.', message_en: 'Message deleted.' });
  });

  // Live updates via SSE
  router.get('/stream', (req, res) => {
    const user = loadUser(req.query.token);
    if (!user) return err(res, 401, 'UNAUTHORIZED', 'يرجى تسجيل الدخول للمتابعة.', 'Authentication required.');

    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.flushHeaders();
    res.write('retry: 3000\n\n');

    const onEvent = (evt) => {
      if (evt.type === 'notification') {
        if (evt.notification.user_id === user.id) {
          res.write(`event: notification\ndata: ${JSON.stringify(evt.notification)}\n\n`);
        }
        return;
      }
      if (['attendance', 'match_deleted', 'announcement', 'match_draw'].includes(evt.type)) {
        res.write(`event: ${evt.type}\ndata: ${JSON.stringify(evt.type === 'match_draw' ? { match_id: evt.match_id, draw: evt.draw } : { match_id: evt.match_id || null })}\n\n`);
        return;
      }
      if (evt.type === 'notification_deleted') {
        res.write(`event: notification_deleted\ndata: {}\n\n`);
        return;
      }
      if (evt.type === 'typing') {
        if (evt.user.id !== user.id && canAccess(user, evt.room)) {
          res.write(`event: typing\ndata: ${JSON.stringify({ room: evt.room, user: evt.user })}\n\n`);
        }
        return;
      }
      if (evt.message && canAccess(user, evt.message.room)) {
        res.write(`event: ${evt.type}\ndata: ${JSON.stringify(evt.message)}\n\n`);
      }
    };
    bus.on('event', onEvent);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    ping.unref?.();
    req.on('close', () => {
      clearInterval(ping);
      bus.off('event', onEvent);
    });
  });

  return router;
}
