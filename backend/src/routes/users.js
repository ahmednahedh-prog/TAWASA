import { Router } from 'express';
import { hashPassword } from '../db.js';
import { requireRoles, signToken } from '../auth.js';

const VALID_ROLES = ['admin', 'coach', 'player'];
const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,40}$/;

const err = (res, status, error, ar, en) =>
  res.status(status).json({ error, message_ar: ar, message_en: en });

function sanitizeUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    username: u.username,
    full_name_ar: u.full_name_ar,
    full_name_en: u.full_name_en,
    role: u.role,
    team_id: u.team_id,
    has_chosen_team: Boolean(u.has_chosen_team || u.role === 'admin'),
    avatar_url: u.avatar_filename ? `/api/uploads/avatars/${u.avatar_filename}` : null,
    created_at: u.created_at
  };
}

function recordUserAudit(db, { action, targetUser, actor, details_ar, details_en }) {
  db.prepare(`
    INSERT INTO user_audit_logs (
      action, target_user_id, target_username, performed_by_user_id, performed_by_name, performed_by_role, details_ar, details_en
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    action,
    targetUser?.id ?? null,
    targetUser?.username ?? null,
    actor.id,
    actor.full_name_ar || actor.username,
    actor.role,
    details_ar,
    details_en
  );
}

export function createUsersRouter(db) {
  const router = Router();
  router.use(requireRoles(['admin']));

  // List all registered users (without password hashes)
  router.get('/', (req, res) => {
    const rows = db
      .prepare(`
        SELECT id, username, full_name_ar, full_name_en, role, team_id, has_chosen_team, avatar_filename, created_at
        FROM users
        ORDER BY CASE role WHEN 'admin' THEN 1 WHEN 'coach' THEN 2 ELSE 3 END, id ASC
      `)
      .all();
    res.json({ users: rows.map(sanitizeUser) });
  });

  // Create a new user account with username & password
  router.post('/', (req, res) => {
    const rawUsername = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');
    const fullNameAr = String(req.body?.full_name_ar ?? '').trim();
    const fullNameEn = String(req.body?.full_name_en ?? '').trim() || fullNameAr;
    const role = req.body?.role || 'player';
    const teamId = req.body?.team_id ? Number(req.body.team_id) : null;

    if (!USERNAME_RE.test(rawUsername)) {
      return err(
        res,
        400,
        'INVALID_USERNAME',
        'اسم المستخدم يجب أن يتكون من 3 إلى 40 حرفاً (أحرف إنجليزية أو أرقام أو _ . - بدون مسافات).',
        'Username must be 3–40 characters (English letters, numbers, _, ., - without spaces).'
      );
    }

    if (password.length < 4) {
      return err(
        res,
        400,
        'WEAK_PASSWORD',
        'كلمة المرور يجب أن لا تقل عن 4 خانات.',
        'Password must be at least 4 characters.'
      );
    }

    if (!fullNameAr) {
      return err(res, 400, 'VALIDATION_ERROR', 'الاسم الكامل مطلوب.', 'Full name is required.');
    }

    if (!VALID_ROLES.includes(role)) {
      return err(res, 400, 'VALIDATION_ERROR', 'نوع الصلاحية غير صالح.', 'Invalid user role.');
    }

    if (teamId !== null) {
      const team = db.prepare('SELECT id FROM teams WHERE id = ?').get(teamId);
      if (!team) return err(res, 404, 'TEAM_NOT_FOUND', 'الفريق المحدد غير موجود.', 'Team not found.');
    }

    const dup = db
      .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)')
      .get(rawUsername);
    if (dup) {
      return err(
        res,
        409,
        'DUPLICATE_USERNAME',
        'اسم المستخدم مستخدم بالفعل، اختر اسماً آخر.',
        'Username is already taken.'
      );
    }

    const hasChosen = role === 'admin' || teamId !== null ? 1 : 0;
    const result = db
      .prepare(`
        INSERT INTO users (username, password_hash, full_name_ar, full_name_en, role, team_id, has_chosen_team)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(rawUsername, hashPassword(password), fullNameAr, fullNameEn, role, teamId, hasChosen);

    const created = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(result.lastInsertRowid));
    recordUserAudit(db, {
      action: 'user_created',
      targetUser: created,
      actor: req.user,
      details_ar: `تم إنشاء حساب المستخدم (${created.username}) — ${created.full_name_ar} بصلاحية (${created.role}).`,
      details_en: `Created user account (${created.username}) with role (${created.role}).`
    });
    res.status(201).json({
      user: sanitizeUser(created),
      message_ar: `تم إنشاء حساب المستخدم (${created.username}) بنجاح.`,
      message_en: `User account (${created.username}) created successfully.`
    });
  });

  // Update user profile, role, team, or reset password
  router.put('/:id', (req, res) => {
    const userId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!existing) {
      return err(res, 404, 'USER_NOT_FOUND', 'المستخدم غير موجود.', 'User not found.');
    }

    const username = req.body?.username !== undefined ? String(req.body.username).trim() : existing.username;
    const fullNameAr = req.body?.full_name_ar !== undefined ? String(req.body.full_name_ar).trim() : existing.full_name_ar;
    const fullNameEn =
      req.body?.full_name_en !== undefined
        ? String(req.body.full_name_en).trim() || fullNameAr
        : existing.full_name_en;
    const role = req.body?.role ?? existing.role;
    const teamId =
      req.body?.team_id === undefined
        ? existing.team_id
        : req.body.team_id
          ? Number(req.body.team_id)
          : null;
    const newPassword = req.body?.password !== undefined ? String(req.body.password) : '';

    if (!USERNAME_RE.test(username)) {
      return err(
        res,
        400,
        'INVALID_USERNAME',
        'اسم المستخدم غير صالح (3 إلى 40 حرفاً إنجليزياً أو أرقاماً بدون مسافات).',
        'Invalid username (3–40 alphanumeric characters without spaces).'
      );
    }

    if (!fullNameAr) {
      return err(res, 400, 'VALIDATION_ERROR', 'الاسم الكامل مطلوب.', 'Full name is required.');
    }

    if (!VALID_ROLES.includes(role)) {
      return err(res, 400, 'VALIDATION_ERROR', 'نوع الصلاحية غير صالح.', 'Invalid role.');
    }

    if (existing.role === 'admin' && role !== 'admin') {
      const { cnt } = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'").get();
      if (cnt <= 1) {
        return err(
          res,
          400,
          'LAST_ADMIN',
          'لا يمكن تغيير صلاحية المسؤول الوحيد في النظام.',
          'Cannot demote the last System Administrator.'
        );
      }
    }

    const dup = db
      .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?')
      .get(username, userId);
    if (dup) {
      return err(res, 409, 'DUPLICATE_USERNAME', 'اسم المستخدم مستخدم بالفعل.', 'Username is already taken.');
    }

    if (teamId !== null) {
      const team = db.prepare('SELECT id FROM teams WHERE id = ?').get(teamId);
      if (!team) return err(res, 404, 'TEAM_NOT_FOUND', 'الفريق المحدد غير موجود.', 'Team not found.');
    }

    let passwordHash = existing.password_hash;
    if (newPassword) {
      if (newPassword.length < 4) {
        return err(
          res,
          400,
          'WEAK_PASSWORD',
          'كلمة المرور الجديدة يجب أن لا تقل عن 4 خانات.',
          'New password must be at least 4 characters.'
        );
      }
      passwordHash = hashPassword(newPassword);
    }

    const hasChosen = role === 'admin' || teamId !== null ? 1 : 0;
    db.prepare(`
      UPDATE users
      SET username = ?, password_hash = ?, full_name_ar = ?, full_name_en = ?, role = ?, team_id = ?, has_chosen_team = ?
      WHERE id = ?
    `).run(username, passwordHash, fullNameAr, fullNameEn, role, teamId, hasChosen, userId);

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    recordUserAudit(db, {
      action: newPassword ? 'user_password_reset' : 'user_updated',
      targetUser: updated,
      actor: req.user,
      details_ar: newPassword
        ? `تم تحديث حساب (${updated.username}) وإعادة تعيين كلمة المرور.`
        : `تم تحديث بيانات حساب المستخدم (${updated.username}).`,
      details_en: newPassword
        ? `Updated user (${updated.username}) and reset password.`
        : `Updated user account (${updated.username}).`
    });
    const freshToken =
      userId === req.user.id
        ? signToken({
            id: updated.id,
            username: updated.username,
            role: updated.role,
            team_id: updated.team_id,
            full_name_ar: updated.full_name_ar,
            full_name_en: updated.full_name_en,
            pwd_fp: updated.password_hash.slice(-12)
          })
        : undefined;

    res.json({
      user: sanitizeUser(updated),
      ...(freshToken ? { token: freshToken } : {}),
      message_ar: newPassword
        ? `تم تحديث بيانات (${updated.username}) وتغيير كلمة المرور بنجاح.`
        : `تم تحديث بيانات المستخدم (${updated.username}) بنجاح.`,
      message_en: newPassword
        ? `Updated (${updated.username}) and changed password.`
        : `Updated user (${updated.username}).`
    });
  });

  // Delete a user account (revokes their access immediately)
  router.delete('/:id', (req, res) => {
    const userId = Number(req.params.id);
    if (userId === req.user.id) {
      return err(
        res,
        400,
        'CANNOT_DELETE_SELF',
        'لا يمكنك حذف حسابك الحالي أثناء تسجيل الدخول.',
        'You cannot delete your own active account.'
      );
    }

    const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!existing) {
      return err(res, 404, 'USER_NOT_FOUND', 'المستخدم غير موجود.', 'User not found.');
    }

    if (existing.role === 'admin') {
      const { cnt } = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'").get();
      if (cnt <= 1) {
        return err(
          res,
          400,
          'LAST_ADMIN',
          'لا يمكن حذف المسؤول الوحيد في النظام.',
          'Cannot delete the last System Administrator.'
        );
      }
    }

    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    recordUserAudit(db, {
      action: 'user_deleted',
      targetUser: existing,
      actor: req.user,
      details_ar: `تم حذف حساب المستخدم (${existing.username}) — ${existing.full_name_ar} وإلغاء دخوله.`,
      details_en: `Deleted user account (${existing.username}) and revoked access.`
    });
    res.json({
      deleted_id: userId,
      message_ar: `تم حذف حساب (${existing.username}) وإلغاء صلاحية دخوله للتطبيق.`,
      message_en: `Deleted user (${existing.username}) and revoked app access.`
    });
  });

  return router;
}
