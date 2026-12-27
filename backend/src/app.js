import express from 'express';
import cors from 'cors';
import multer from 'multer';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { createDatabase, verifyPassword } from './db.js';
import { signToken, authenticate, requireRoles } from './auth.js';
import { createTeamsRouter, formatTeam } from './routes/teams.js';
import { recordAudit } from './utils/audit.js';
import { createPlayersRouter } from './routes/players.js';
import { createMatchesRouter } from './routes/matches.js';
import { createAuditRouter } from './routes/audit.js';
import { createChatRouter } from './routes/chat.js';
import { createNotificationsRouter } from './routes/notifications.js';
import { createUsersRouter } from './routes/users.js';
import { sendPushToUsers } from './utils/fcm.js';
import { EventEmitter } from 'node:events';
import {
  renderPlaceholderSvg,
  MAX_LOGO_SIZE_BYTES,
  validateImageMagicBytes,
  deleteLogoFile
} from './utils/logoStorage.js';

export function createApp({ dbPath, uploadsDir, avatarsDir, staticDir } = {}) {
  const db = createDatabase(dbPath);
  const resolvedAvatarsDir = avatarsDir || `${uploadsDir}-avatars`;
  const resolvedChatDir = `${uploadsDir}-chat`;
  fs.mkdirSync(uploadsDir, { recursive: true });
  const avatarUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_LOGO_SIZE_BYTES }
  });

  const app = express();
  // Shared real-time event bus (chat messages, notifications, attendance updates)
  const bus = new EventEmitter();
  bus.setMaxListeners(0);

  // Forward notifications & chat messages to FCM when FCM_SERVER_KEY is configured
  bus.on('event', (evt) => {
    if (evt.type === 'notification' && evt.notification) {
      sendPushToUsers(db, [evt.notification.user_id], {
        title: evt.notification.title_ar,
        body: evt.notification.body_ar,
        data: {
          type: evt.notification.type || 'notification',
          match_id: evt.notification.match_id ? String(evt.notification.match_id) : ''
        }
      });
    } else if (evt.type === 'message' && evt.message) {
      const recipients = db
        .prepare('SELECT id FROM users WHERE id != ?')
        .all(evt.message.user.id)
        .map((r) => r.id);
      if (recipients.length) {
        sendPushToUsers(db, recipients, {
          title: `💬 ${evt.message.user.full_name_ar}`,
          body: evt.message.body,
          data: { type: 'chat', room: evt.message.room }
        });
      }
    }
  });
  app.use(cors());
  app.use(express.json({ limit: '100kb' }));
  app.use((req, res, next) => {
    req.db = db;
    next();
  });

  // Health check for cloud hosting / load balancers
  app.get('/api/health', (req, res) => res.json({ status: 'ok', time: new Date().toISOString() }));

  // Auth
  app.post('/api/auth/login', (req, res) => {
    const { username, password } = req.body || {};
    const user = db
      .prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?)')
      .get(String(username || '').trim());
    if (!user || !verifyPassword(String(password || ''), user.password_hash)) {
      return res.status(401).json({
        error: 'INVALID_CREDENTIALS',
        message_ar: 'اسم المستخدم أو كلمة المرور غير صحيحة.',
        message_en: 'Invalid username or password.'
      });
    }
    const payload = {
      id: user.id,
      username: user.username,
      role: user.role,
      team_id: user.team_id,
      has_chosen_team: Boolean(user.has_chosen_team || user.role === 'admin'),
      avatar_url: user.avatar_filename ? `/api/uploads/avatars/${user.avatar_filename}` : null,
      full_name_ar: user.full_name_ar,
      full_name_en: user.full_name_en,
      pwd_fp: user.password_hash.slice(-12)
    };
    const { pwd_fp, ...publicUser } = payload;
    res.json({ token: signToken(payload), user: publicUser });
  });

  app.get('/api/auth/me', authenticate, (req, res) => res.json({ user: req.user }));

  // Upload or replace the signed-in user's personal profile picture (avatar)
  app.post(
    '/api/auth/avatar',
    authenticate,
    (req, res, next) => {
      avatarUpload.single('avatar')(req, res, (err) => {
        if (err) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({
              error: 'FILE_TOO_LARGE',
              message_ar: 'حجم الصورة يتجاوز الحد الأقصى المسموح (2 ميجابايت).',
              message_en: 'Profile image exceeds the 2MB size limit.'
            });
          }
          return res.status(400).json({
            error: 'UPLOAD_ERROR',
            message_ar: 'فشل رفع الصورة.',
            message_en: err.message || 'Upload failed.'
          });
        }
        next();
      });
    },
    (req, res) => {
      if (!req.file || !req.file.buffer) {
        return res.status(400).json({
          error: 'MISSING_FILE',
          message_ar: 'يرجى اختيار صورة شخصية (PNG أو JPG).',
          message_en: 'Please select a profile picture (PNG or JPG).'
        });
      }
      const check = validateImageMagicBytes(req.file.buffer);
      if (!check.valid) {
        return res.status(400).json({
          error: 'INVALID_IMAGE_FORMAT',
          message_ar: 'صيغة الصورة غير مدعومة. الصيغ المسموحة هي PNG و JPG فقط.',
          message_en: 'Unsupported image format. Only PNG and JPG are allowed.'
        });
      }

      const dbUser = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
      if (!dbUser) {
        return res.status(401).json({
          error: 'UNAUTHORIZED',
          message_ar: 'يرجى تسجيل الدخول.',
          message_en: 'Authentication required.'
        });
      }

      fs.mkdirSync(resolvedAvatarsDir, { recursive: true });
      const filename = `avatar-${crypto.randomUUID()}${check.ext}`;
      fs.writeFileSync(path.join(resolvedAvatarsDir, filename), req.file.buffer);
      if (dbUser.avatar_filename) {
        deleteLogoFile(resolvedAvatarsDir, dbUser.avatar_filename);
      }

      db.prepare('UPDATE users SET avatar_filename = ? WHERE id = ?').run(filename, dbUser.id);
      const avatar_url = `/api/uploads/avatars/${filename}`;
      res.json({
        user: { ...req.user, avatar_url },
        avatar_url,
        message_ar: 'تم حفظ صورتك الشخصية بنجاح.',
        message_en: 'Your profile picture has been saved.'
      });
    }
  );

  app.delete('/api/auth/avatar', authenticate, (req, res) => {
    const dbUser = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!dbUser) {
      return res.status(401).json({
        error: 'UNAUTHORIZED',
        message_ar: 'يرجى تسجيل الدخول.',
        message_en: 'Authentication required.'
      });
    }
    if (dbUser.avatar_filename) {
      deleteLogoFile(resolvedAvatarsDir, dbUser.avatar_filename);
      db.prepare('UPDATE users SET avatar_filename = NULL WHERE id = ?').run(dbUser.id);
    }
    res.json({
      user: { ...req.user, avatar_url: null },
      message_ar: 'تم حذف الصورة الشخصية.',
      message_en: 'Profile picture removed.'
    });
  });

  // First-time login team selection for users without an assigned team
  app.post('/api/auth/choose-team', authenticate, (req, res) => {
    const dbUser = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!dbUser) {
      return res.status(401).json({
        error: 'UNAUTHORIZED',
        message_ar: 'يرجى تسجيل الدخول.',
        message_en: 'Authentication required.'
      });
    }
    if (dbUser.role === 'admin' || dbUser.has_chosen_team) {
      return res.status(400).json({
        error: 'ALREADY_CHOSEN',
        message_ar: 'تم اختيار الفريق مسبقاً ولا يمكن تغييره إلا عن طريق المسؤول أو المدرب.',
        message_en: 'Team has already been chosen and can only be changed by an Admin or Coach.'
      });
    }

    const teamId = Number(req.body?.team_id);
    const position = ['GK', 'DEF', 'MID', 'FWD'].includes(req.body?.position) ? req.body.position : 'MID';
    const requestedJersey = req.body?.jersey_number ? Number(req.body.jersey_number) : null;

    if (!teamId) {
      return res.status(400).json({
        error: 'VALIDATION_ERROR',
        message_ar: 'يرجى اختيار الفريق الذي ترغب باللعب له.',
        message_en: 'Please select a team to join.'
      });
    }

    try {
      db.exec('BEGIN IMMEDIATE;');
      const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(teamId);
      if (!team) {
        db.exec('ROLLBACK;');
        return res.status(404).json({
          error: 'TEAM_NOT_FOUND',
          message_ar: 'الفريق المحدد غير موجود.',
          message_en: 'Selected team not found.'
        });
      }

      if (dbUser.role === 'player') {
        const existingPlayer = db
          .prepare('SELECT id FROM players WHERE team_id = ? AND full_name_ar = ?')
          .get(teamId, dbUser.full_name_ar);

        if (!existingPlayer) {
          const { cnt } = db.prepare('SELECT COUNT(*) AS cnt FROM players WHERE team_id = ?').get(teamId);
          if (cnt >= team.max_players) {
            db.exec('ROLLBACK;');
            return res.status(400).json({
              error: 'TEAM_ROSTER_FULL',
              message_ar: `قائمة ${team.name_ar} مكتملة (${team.max_players}/${team.max_players} لاعبين). يرجى اختيار الفريق الآخر.`,
              message_en: `${team.name_en} roster is full (${team.max_players}/${team.max_players} players). Please choose another team.`
            });
          }

          const taken = new Set(
            db
              .prepare('SELECT jersey_number FROM players WHERE team_id = ?')
              .all(teamId)
              .map((r) => r.jersey_number)
          );
          let jersey =
            Number.isInteger(requestedJersey) &&
            requestedJersey >= 1 &&
            requestedJersey <= 99 &&
            !taken.has(requestedJersey)
              ? requestedJersey
              : null;

          if (!jersey) {
            for (let n = 1; n <= 99; n++) {
              if (!taken.has(n)) {
                jersey = n;
                break;
              }
            }
          }

          const ins = db
            .prepare(`
              INSERT INTO players (team_id, full_name_ar, full_name_en, jersey_number, position, status)
              VALUES (?, ?, ?, ?, ?, 'active')
            `)
            .run(teamId, dbUser.full_name_ar, dbUser.full_name_en, jersey, position);
          const createdPlayerId = Number(ins.lastInsertRowid);

          recordAudit(db, {
            entity_type: 'roster',
            action: 'player_first_login_join',
            team_id: teamId,
            player_id: createdPlayerId,
            player_name: dbUser.full_name_ar,
            user: req.user,
            details_ar: `انضم اللاعب ${dbUser.full_name_ar} (#${jersey}) إلى ${team.name_ar} عند تسجيل دخوله لأول مرة.`,
            details_en: `Player ${dbUser.full_name_en} (#${jersey}) joined ${team.name_en} upon first login.`
          });
          db.prepare('UPDATE users SET player_id = ? WHERE id = ?').run(createdPlayerId, dbUser.id);
        } else {
          db.prepare('UPDATE users SET player_id = ? WHERE id = ?').run(existingPlayer.id, dbUser.id);
        }
      }

      db.prepare('UPDATE users SET team_id = ?, has_chosen_team = 1 WHERE id = ?').run(teamId, dbUser.id);
      db.exec('COMMIT;');

      const updatedUser = db.prepare('SELECT * FROM users WHERE id = ?').get(dbUser.id);
      const updatedTeam = db.prepare('SELECT * FROM teams WHERE id = ?').get(teamId);
      res.json({
        user: {
          id: updatedUser.id,
          username: updatedUser.username,
          role: updatedUser.role,
          team_id: updatedUser.team_id,
          has_chosen_team: true,
          avatar_url: updatedUser.avatar_filename ? `/api/uploads/avatars/${updatedUser.avatar_filename}` : null,
          full_name_ar: updatedUser.full_name_ar,
          full_name_en: updatedUser.full_name_en
        },
        team: formatTeam(db, updatedTeam),
        message_ar: `مرحباً بك في ${updatedTeam.name_ar}! تم انضمامك للفريق بنجاح.`,
        message_en: `Welcome to ${updatedTeam.name_en}! You have joined the team.`
      });
    } catch (e) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // ignore
      }
      if (String(e.message).includes('TEAM_ROSTER_FULL')) {
        return res.status(400).json({
          error: 'TEAM_ROSTER_FULL',
          message_ar: 'قائمة هذا الفريق مكتملة (7/7 لاعبين). يرجى اختيار فريق آخر.',
          message_en: 'This team roster is full (7/7 players). Please choose another team.'
        });
      }
      throw e;
    }
  });

  // Placeholder logos (SVG, generated per team) — replaced transparently when a real logo is uploaded
  app.get('/api/placeholders/:slug.svg', (req, res) => {
    const team = db.prepare('SELECT * FROM teams WHERE slug = ?').get(req.params.slug);
    if (!team) return res.status(404).end();
    res.type('image/svg+xml').set('Cache-Control', 'public, max-age=3600').send(renderPlaceholderSvg(team));
  });

  // Uploaded logos & user avatars: served read-only with safe headers
  const safeStaticOpts = {
    index: false,
    dotfiles: 'deny',
    setHeaders: (res) => {
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('Content-Security-Policy', "default-src 'none'");
    }
  };
  app.use('/api/uploads/logos', express.static(uploadsDir, safeStaticOpts));
  app.use('/api/uploads/avatars', express.static(resolvedAvatarsDir, safeStaticOpts));
  app.use('/api/uploads/chat', express.static(resolvedChatDir, safeStaticOpts));

  // Admin database backup download (creates a clean snapshot copy)
  app.get('/api/admin/backup', authenticate, requireRoles(['admin']), (req, res) => {
    if (!dbPath || dbPath === ':memory:') {
      return res.status(400).json({ error: 'IN_MEMORY_DB', message_ar: 'لا تتوفر نسخة احتياطية لقاعدة البيانات المؤقتة.', message_en: 'No backup for in-memory DB.' });
    }
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // ignore if not WAL
    }
    const stamp = new Date().toISOString().slice(0, 10);
    res.download(dbPath, `tawasa-backup-${stamp}.db`);
  });

  // All application data routes require a valid authenticated user account
  app.use('/api/users', authenticate, createUsersRouter(db));
  app.use('/api/teams', authenticate, createTeamsRouter(db, uploadsDir));
  app.use('/api/chat', createChatRouter(db, bus, resolvedChatDir));
  app.use('/api/notifications', authenticate, createNotificationsRouter(db, bus));
  app.use('/api/audit-logs', authenticate, requireRoles(['admin', 'coach']), createAuditRouter(db));
  app.use('/api', authenticate, createPlayersRouter(db));
  app.use('/api', authenticate, createMatchesRouter(db, bus));

  if (staticDir && fs.existsSync(staticDir)) {
    app.use(express.static(staticDir));
    app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(path.join(staticDir, 'index.html')));
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).json({
      error: 'SERVER_ERROR',
      message_ar: 'حدث خطأ غير متوقع في الخادم.',
      message_en: 'Unexpected server error.'
    });
  });

  return { app, db, bus };
}
