import { Router } from 'express';
import multer from 'multer';
import { authenticate, requireRoles } from '../auth.js';
import {
  MAX_LOGO_SIZE_BYTES,
  validateImageMagicBytes,
  saveSecureLogo,
  deleteLogoFile
} from '../utils/logoStorage.js';
import { recordAudit } from '../utils/audit.js';

export function formatTeam(db, team) {
  const { cnt } = db
    .prepare('SELECT COUNT(*) AS cnt FROM players WHERE team_id = ?')
    .get(team.id);
  return {
    ...team,
    player_count: cnt,
    is_full: cnt >= team.max_players,
    has_custom_logo: Boolean(team.logo_filename),
    logo_url: team.logo_filename
      ? `/api/uploads/logos/${team.logo_filename}`
      : `${team.placeholder_logo_url}${team.updated_at ? `?v=${encodeURIComponent(team.updated_at)}` : ''}`
  };
}

export function checkCoachTeamScope(req, res, teamId) {
  if (req.user?.role === 'coach' && req.user.team_id && Number(req.user.team_id) !== Number(teamId)) {
    res.status(403).json({
      error: 'TEAM_ACCESS_DENIED',
      message_ar: 'صلاحية المدرب مقتصرة على إدارة فريقه فقط.',
      message_en: 'Coaches can only manage their own assigned team.'
    });
    return false;
  }
  return true;
}

export function createTeamsRouter(db, uploadsDir) {
  const router = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_LOGO_SIZE_BYTES }
  });

  // Public/authenticated read: list all teams with current roster counts and logos
  router.get('/', (req, res) => {
    const teams = db.prepare('SELECT * FROM teams ORDER BY id ASC').all();
    res.json({ teams: teams.map((t) => formatTeam(db, t)) });
  });

  // Get single team profile + its players
  router.get('/:id', (req, res) => {
    const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(Number(req.params.id));
    if (!team) {
      return res.status(404).json({
        error: 'TEAM_NOT_FOUND',
        message_ar: 'الفريق غير موجود.',
        message_en: 'Team not found.'
      });
    }
    const players = db
      .prepare('SELECT * FROM players WHERE team_id = ? ORDER BY jersey_number ASC, id ASC')
      .all(team.id);
    res.json({ team: formatTeam(db, team), players });
  });

  // Update team name, coach name, and description (System Admin & Coach only)
  router.put('/:id', authenticate, requireRoles(['admin', 'coach']), (req, res) => {
    const teamId = Number(req.params.id);
    if (!checkCoachTeamScope(req, res, teamId)) return;
    const existing = db.prepare('SELECT * FROM teams WHERE id = ?').get(teamId);
    if (!existing) {
      return res.status(404).json({
        error: 'TEAM_NOT_FOUND',
        message_ar: 'الفريق غير موجود.',
        message_en: 'Team not found.'
      });
    }

    const nameAr = req.body?.name_ar !== undefined ? String(req.body.name_ar).trim() : existing.name_ar;
    const nameEn =
      req.body?.name_en !== undefined ? String(req.body.name_en).trim() || nameAr : existing.name_en;
    const coachAr =
      req.body?.coach_name_ar !== undefined ? String(req.body.coach_name_ar).trim() : existing.coach_name_ar;
    const coachEn =
      req.body?.coach_name_en !== undefined
        ? String(req.body.coach_name_en).trim() || coachAr
        : existing.coach_name_en;
    const descAr =
      req.body?.description_ar !== undefined
        ? String(req.body.description_ar).trim() || existing.description_ar
        : existing.description_ar;
    const descEn =
      req.body?.description_en !== undefined
        ? String(req.body.description_en).trim() || descAr
        : existing.description_en;

    if (!nameAr || nameAr.length > 100) {
      return res.status(400).json({
        error: 'VALIDATION_ERROR',
        message_ar: 'يرجى إدخال اسم الفريق بشكل صحيح (بحد أقصى 100 حرف).',
        message_en: 'Valid team name is required (max 100 characters).'
      });
    }

    if (!coachAr || coachAr.length > 100) {
      return res.status(400).json({
        error: 'VALIDATION_ERROR',
        message_ar: 'يرجى إدخال اسم المدرب بشكل صحيح (بحد أقصى 100 حرف).',
        message_en: 'Valid coach name is required (max 100 characters).'
      });
    }

    db.prepare(`
      UPDATE teams
      SET name_ar = ?, name_en = ?, coach_name_ar = ?, coach_name_en = ?,
          description_ar = ?, description_en = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(nameAr, nameEn, coachAr, coachEn, descAr, descEn, teamId);

    recordAudit(db, {
      entity_type: 'roster',
      action: 'team_updated',
      team_id: teamId,
      user: req.user,
      details_ar: `تم تحديث بيانات الفريق (${nameAr}) — المدرب: ${coachAr}.`,
      details_en: `Updated team info (${nameEn}) — Coach: ${coachEn}.`
    });

    const updated = db.prepare('SELECT * FROM teams WHERE id = ?').get(teamId);
    res.json({
      team: formatTeam(db, updated),
      message_ar: 'تم تحديث اسم الفريق والمدرب بنجاح.',
      message_en: 'Team and coach names updated successfully.'
    });
  });

  // Upload or replace team logo (System Admin & Coach only)
  router.post(
    '/:id/logo',
    authenticate,
    requireRoles(['admin', 'coach']),
    (req, res, next) => {
      upload.single('logo')(req, res, (err) => {
        if (err) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({
              error: 'FILE_TOO_LARGE',
              message_ar: 'حجم الشعار يتجاوز الحد الأقصى المسموح (2 ميجابايت).',
              message_en: 'Logo file exceeds the 2MB maximum size limit.'
            });
          }
          return res.status(400).json({
            error: 'UPLOAD_ERROR',
            message_ar: 'فشل رفع الملف.',
            message_en: err.message || 'File upload failed.'
          });
        }
        next();
      });
    },
    (req, res) => {
      const teamId = Number(req.params.id);
      if (!checkCoachTeamScope(req, res, teamId)) return;
      const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(teamId);
      if (!team) {
        return res.status(404).json({
          error: 'TEAM_NOT_FOUND',
          message_ar: 'الفريق غير موجود.',
          message_en: 'Team not found.'
        });
      }

      if (!req.file || !req.file.buffer) {
        return res.status(400).json({
          error: 'MISSING_FILE',
          message_ar: 'يرجى اختيار ملف صورة الشعار (PNG أو JPG).',
          message_en: 'Please select a logo image file (PNG or JPG).'
        });
      }

      const check = validateImageMagicBytes(req.file.buffer);
      if (!check.valid) {
        return res.status(400).json({
          error: 'INVALID_IMAGE_FORMAT',
          message_ar: 'صيغة الملف غير مدعومة. الصيغ المدعومة هي PNG و JPG فقط.',
          message_en: 'Unsupported image format. Only valid PNG and JPG files are allowed.'
        });
      }

      const isReplace = Boolean(team.logo_filename);
      const previousFilename = team.logo_filename;
      const newFilename = saveSecureLogo(uploadsDir, req.file.buffer, check.ext);

      db.prepare("UPDATE teams SET logo_filename = ?, updated_at = datetime('now') WHERE id = ?").run(
        newFilename,
        teamId
      );

      if (previousFilename) {
        deleteLogoFile(uploadsDir, previousFilename);
      }

      const action = isReplace ? 'logo_replaced' : 'logo_uploaded';
      recordAudit(db, {
        entity_type: 'logo',
        action,
        team_id: teamId,
        user: req.user,
        details_ar: isReplace
          ? `تم استبدال شعار ${team.name_ar}.`
          : `تم رفع شعار جديد لـ ${team.name_ar}.`,
        details_en: isReplace
          ? `Replaced team logo for ${team.name_en}.`
          : `Uploaded new team logo for ${team.name_en}.`
      });

      const updated = db.prepare('SELECT * FROM teams WHERE id = ?').get(teamId);
      res.status(200).json({
        team: formatTeam(db, updated),
        message_ar: isReplace ? 'تم استبدال الشعار بنجاح.' : 'تم رفع الشعار بنجاح.',
        message_en: isReplace ? 'Team logo replaced successfully.' : 'Team logo uploaded successfully.'
      });
    }
  );

  // Remove custom team logo and revert to placeholder (System Admin & Coach only)
  router.delete('/:id/logo', authenticate, requireRoles(['admin', 'coach']), (req, res) => {
    const teamId = Number(req.params.id);
    if (!checkCoachTeamScope(req, res, teamId)) return;
    const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(teamId);
    if (!team) {
      return res.status(404).json({
        error: 'TEAM_NOT_FOUND',
        message_ar: 'الفريق غير موجود.',
        message_en: 'Team not found.'
      });
    }

    if (!team.logo_filename) {
      return res.status(400).json({
        error: 'NO_CUSTOM_LOGO',
        message_ar: 'الفريق يستخدم الشعار الافتراضي بالفعل.',
        message_en: 'Team is already using the placeholder logo.'
      });
    }

    deleteLogoFile(uploadsDir, team.logo_filename);
    db.prepare("UPDATE teams SET logo_filename = NULL, updated_at = datetime('now') WHERE id = ?").run(
      teamId
    );

    recordAudit(db, {
      entity_type: 'logo',
      action: 'logo_removed',
      team_id: teamId,
      user: req.user,
      details_ar: `تم حذف شعار ${team.name_ar} والعودة إلى الشعار الافتراضي.`,
      details_en: `Removed custom logo for ${team.name_en} and reverted to placeholder.`
    });

    const updated = db.prepare('SELECT * FROM teams WHERE id = ?').get(teamId);
    res.json({
      team: formatTeam(db, updated),
      message_ar: 'تم حذف الشعار والعودة إلى الشعار الافتراضي.',
      message_en: 'Team logo removed; reverted to placeholder.'
    });
  });

  return router;
}
