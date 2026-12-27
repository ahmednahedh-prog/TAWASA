import { Router } from 'express';
import { authenticate, requireRoles } from '../auth.js';
import { registerDeviceToken, removeDeviceToken } from '../utils/fcm.js';

const err = (res, status, error, ar, en) => res.status(status).json({ error, message_ar: ar, message_en: en });

export function createNotificationsRouter(db, bus) {
  const router = Router();
  router.use(authenticate);

  router.get('/', (req, res) => {
    const notifications = db
      .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50')
      .all(req.user.id);
    const { cnt } = db.prepare('SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND read_at IS NULL').get(req.user.id);
    res.json({ notifications, unread_count: cnt });
  });

  // Admin broadcasts a custom notification & announcement to all app users
  router.post('/broadcast', requireRoles(['admin']), (req, res) => {
    const title_ar = String(req.body?.title_ar ?? '').trim();
    const body_ar = String(req.body?.body_ar ?? '').trim();
    const title_en = String(req.body?.title_en ?? '').trim() || title_ar;
    const body_en = String(req.body?.body_en ?? '').trim() || body_ar;
    const rawTeamId = req.body?.team_id;
    const teamId = rawTeamId ? Number(rawTeamId) : null;

    if (!title_ar) return err(res, 400, 'VALIDATION_ERROR', 'يرجى إدخال عنوان الإشعار.', 'Notification title is required.');
    if (title_ar.length > 200) return err(res, 400, 'VALIDATION_ERROR', 'العنوان طويل جداً (الحد الأقصى 200 حرف).', 'Title exceeds 200 characters.');
    if (!body_ar) return err(res, 400, 'VALIDATION_ERROR', 'يرجى إدخال نص الإشعار.', 'Notification message is required.');
    if (body_ar.length > 1000) return err(res, 400, 'VALIDATION_ERROR', 'نص الإشعار طويل جداً (الحد الأقصى 1000 حرف).', 'Message exceeds 1000 characters.');

    if (teamId !== null) {
      const team = db.prepare('SELECT id FROM teams WHERE id = ?').get(teamId);
      if (!team) return err(res, 404, 'TEAM_NOT_FOUND', 'الفريق المحدد غير موجود.', 'Selected team not found.');
    }

    const pushedIds = [];
    let announcementId;

    db.exec('BEGIN;');
    try {
      announcementId = Number(
        db.prepare(`
          INSERT INTO announcements (team_id, title_ar, title_en, body_ar, body_en, author_name_ar, author_name_en)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(teamId, title_ar, title_en, body_ar, body_en, req.user.full_name_ar, req.user.full_name_en).lastInsertRowid
      );

      const users = db.prepare('SELECT id FROM users').all();
      const ins = db.prepare(`
        INSERT INTO notifications (user_id, type, match_id, team_id, announcement_id, title_ar, title_en, body_ar, body_en, read_at)
        VALUES (?, 'admin_broadcast', NULL, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const u of users) {
        const isSender = u.id === req.user.id;
        const nid = Number(
          ins.run(u.id, teamId, announcementId, title_ar, title_en, body_ar, body_en, isSender ? new Date().toISOString() : null).lastInsertRowid
        );
        if (!isSender) pushedIds.push(nid);
      }

      db.exec('COMMIT;');
    } catch (e) {
      db.exec('ROLLBACK;');
      throw e;
    }

    for (const nid of pushedIds) {
      const n = db.prepare('SELECT * FROM notifications WHERE id = ?').get(nid);
      if (n) bus?.emit('event', { type: 'notification', notification: n });
    }
    bus?.emit('event', { type: 'announcement', announcement_id: announcementId });

    res.status(201).json({
      announcement_id: announcementId,
      notified: pushedIds.length,
      message_ar: `تم إرسال الإشعار وتعميمه لجميع مستخدمي التطبيق (${pushedIds.length} مشترك).`,
      message_en: `Notification sent to all app users (${pushedIds.length} subscribers).`
    });
  });

  router.post('/device-token', (req, res) => {
    const ok = registerDeviceToken(db, req.user.id, req.body?.token, req.body?.platform || 'android');
    if (!ok) {
      return err(res, 400, 'INVALID_TOKEN', 'رمز الإشعارات غير صالح.', 'Invalid device token.');
    }
    res.json({ ok: true });
  });

  router.delete('/device-token', (req, res) => {
    removeDeviceToken(db, req.user.id, req.body?.token);
    res.json({ ok: true });
  });

  router.post('/read-all', (req, res) => {
    db.prepare("UPDATE notifications SET read_at = datetime('now') WHERE user_id = ? AND read_at IS NULL").run(req.user.id);
    res.json({ ok: true });
  });

  router.post('/:id/read', (req, res) => {
    const r = db
      .prepare("UPDATE notifications SET read_at = COALESCE(read_at, datetime('now')) WHERE id = ? AND user_id = ?")
      .run(Number(req.params.id), req.user.id);
    if (!r.changes) return res.status(404).json({ error: 'NOT_FOUND', message_ar: 'الإشعار غير موجود.', message_en: 'Notification not found.' });
    res.json({ ok: true });
  });

  // Admin deletes a notification across all app users (and its linked announcement if present)
  router.delete('/:id', requireRoles(['admin']), (req, res) => {
    const notifId = Number(req.params.id);
    const target = db.prepare('SELECT * FROM notifications WHERE id = ?').get(notifId);
    if (!target) {
      return err(res, 404, 'NOT_FOUND', 'الإشعار غير موجود.', 'Notification not found.');
    }

    db.exec('BEGIN;');
    try {
      if (target.announcement_id) {
        db.prepare('DELETE FROM notifications WHERE announcement_id = ?').run(target.announcement_id);
        db.prepare('DELETE FROM announcements WHERE id = ?').run(target.announcement_id);
      } else {
        db.prepare('DELETE FROM notifications WHERE type = ? AND title_ar = ? AND body_ar = ?').run(
          target.type,
          target.title_ar,
          target.body_ar
        );
        db.prepare('DELETE FROM announcements WHERE title_ar = ? AND body_ar = ?').run(
          target.title_ar,
          target.body_ar
        );
      }
      db.exec('COMMIT;');
    } catch (e) {
      db.exec('ROLLBACK;');
      throw e;
    }

    bus?.emit('event', { type: 'notification_deleted', id: notifId });
    bus?.emit('event', { type: 'announcement' });
    res.json({
      deleted_id: notifId,
      message_ar: 'تم حذف الإشعار لدى جميع مستخدمي التطبيق.',
      message_en: 'Notification deleted for all users.'
    });
  });

  return router;
}
