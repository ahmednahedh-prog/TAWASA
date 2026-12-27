import { Router } from 'express';
import { authenticate, requireRoles } from '../auth.js';
import { recordAudit } from '../utils/audit.js';
import { formatTeam, checkCoachTeamScope } from './teams.js';

const VALID_POSITIONS = ['GK', 'DEF', 'MID', 'FWD'];
const VALID_STATUSES = ['active', 'injured', 'suspended'];

export function createPlayersRouter(db) {
  const router = Router();

  // Add player to a team (Admin & Coach only; backend enforces 7-player limit)
  router.post('/teams/:teamId/players', authenticate, requireRoles(['admin', 'coach']), (req, res) => {
    const teamId = Number(req.params.teamId);
    if (!checkCoachTeamScope(req, res, teamId)) return;
    const {
      full_name_ar,
      full_name_en,
      jersey_number,
      position = 'MID',
      phone = '',
      status = 'active'
    } = req.body || {};

    if (!full_name_ar || !String(full_name_ar).trim()) {
      return res.status(400).json({
        error: 'VALIDATION_ERROR',
        message_ar: 'اسم اللاعب بالعربية مطلوب.',
        message_en: 'Player Arabic name is required.'
      });
    }

    const jersey = Number(jersey_number);
    if (!Number.isInteger(jersey) || jersey < 1 || jersey > 99) {
      return res.status(400).json({
        error: 'VALIDATION_ERROR',
        message_ar: 'رقم القميص يجب أن يكون بين 1 و 99.',
        message_en: 'Jersey number must be an integer between 1 and 99.'
      });
    }

    if (!VALID_POSITIONS.includes(position)) {
      return res.status(400).json({
        error: 'VALIDATION_ERROR',
        message_ar: 'مركز اللعب غير صالح.',
        message_en: 'Invalid player position.'
      });
    }

    if (!VALID_STATUSES.includes(status)) {
      return res.status(400).json({
        error: 'VALIDATION_ERROR',
        message_ar: 'حالة اللاعب غير صالحة.',
        message_en: 'Invalid player status.'
      });
    }

    try {
      db.exec('BEGIN IMMEDIATE;');
      const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(teamId);
      if (!team) {
        db.exec('ROLLBACK;');
        return res.status(404).json({
          error: 'TEAM_NOT_FOUND',
          message_ar: 'الفريق غير موجود.',
          message_en: 'Team not found.'
        });
      }

      const { cnt } = db
        .prepare('SELECT COUNT(*) AS cnt FROM players WHERE team_id = ?')
        .get(teamId);

      if (cnt >= team.max_players) {
        db.exec('ROLLBACK;');
        return res.status(400).json({
          error: 'TEAM_ROSTER_FULL',
          message_ar: `قائمة ${team.name_ar} مكتملة (${team.max_players}/${team.max_players} لاعبين). لا يمكن إضافة لاعبين جدد.`,
          message_en: `${team.name_en} roster is full (${team.max_players}/${team.max_players} players). Cannot add more players.`
        });
      }

      const dupJersey = db
        .prepare('SELECT id FROM players WHERE team_id = ? AND jersey_number = ?')
        .get(teamId, jersey);
      if (dupJersey) {
        db.exec('ROLLBACK;');
        return res.status(409).json({
          error: 'DUPLICATE_JERSEY',
          message_ar: `رقم القميص ${jersey} مستخدم بالفعل في هذا الفريق.`,
          message_en: `Jersey number ${jersey} is already taken in this team.`
        });
      }

      const cleanNameAr = String(full_name_ar).trim();
      const cleanNameEn = String(full_name_en || cleanNameAr).trim();

      const insertRes = db
        .prepare(`
          INSERT INTO players (team_id, full_name_ar, full_name_en, jersey_number, position, phone, status)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `)
        .run(teamId, cleanNameAr, cleanNameEn, jersey, position, String(phone || '').trim(), status);

      const newPlayerId = Number(insertRes.lastInsertRowid);

      recordAudit(db, {
        entity_type: 'roster',
        action: 'player_added',
        team_id: teamId,
        player_id: newPlayerId,
        player_name: cleanNameAr,
        user: req.user,
        details_ar: `تمت إضافة اللاعب ${cleanNameAr} (#${jersey}) إلى ${team.name_ar}.`,
        details_en: `Added player ${cleanNameEn} (#${jersey}) to ${team.name_en}.`
      });

      db.exec('COMMIT;');

      const player = db.prepare('SELECT * FROM players WHERE id = ?').get(newPlayerId);
      const updatedTeam = db.prepare('SELECT * FROM teams WHERE id = ?').get(teamId);
      res.status(201).json({
        player,
        team: formatTeam(db, updatedTeam),
        message_ar: 'تمت إضافة اللاعب بنجاح.',
        message_en: 'Player added successfully.'
      });
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // ignore rollback error if not in transaction
      }
      if (String(err.message).includes('TEAM_ROSTER_FULL')) {
        return res.status(400).json({
          error: 'TEAM_ROSTER_FULL',
          message_ar: 'قائمة الفريق مكتملة (7/7 لاعبين).',
          message_en: 'Team roster is full (7/7 players).'
        });
      }
      throw err;
    }
  });

  // Edit player profile (Admin & Coach only)
  router.put('/players/:id', authenticate, requireRoles(['admin', 'coach']), (req, res) => {
    const playerId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM players WHERE id = ?').get(playerId);
    if (!existing) {
      return res.status(404).json({
        error: 'PLAYER_NOT_FOUND',
        message_ar: 'اللاعب غير موجود.',
        message_en: 'Player not found.'
      });
    }
    if (!checkCoachTeamScope(req, res, existing.team_id)) return;

    const {
      full_name_ar = existing.full_name_ar,
      full_name_en = existing.full_name_en,
      jersey_number = existing.jersey_number,
      position = existing.position,
      phone = existing.phone,
      status = existing.status,
      goals = existing.goals,
      assists = existing.assists,
      matches_played = existing.matches_played
    } = req.body || {};

    const jersey = Number(jersey_number);
    if (!Number.isInteger(jersey) || jersey < 1 || jersey > 99) {
      return res.status(400).json({
        error: 'VALIDATION_ERROR',
        message_ar: 'رقم القميص يجب أن يكون بين 1 و 99.',
        message_en: 'Jersey number must be an integer between 1 and 99.'
      });
    }

    if (!VALID_POSITIONS.includes(position) || !VALID_STATUSES.includes(status)) {
      return res.status(400).json({
        error: 'VALIDATION_ERROR',
        message_ar: 'المركز أو الحالة غير صالحة.',
        message_en: 'Invalid position or status.'
      });
    }

    const dupJersey = db
      .prepare('SELECT id FROM players WHERE team_id = ? AND jersey_number = ? AND id != ?')
      .get(existing.team_id, jersey, playerId);
    if (dupJersey) {
      return res.status(409).json({
        error: 'DUPLICATE_JERSEY',
        message_ar: `رقم القميص ${jersey} مستخدم بالفعل في هذا الفريق.`,
        message_en: `Jersey number ${jersey} is already taken in this team.`
      });
    }

    const cleanNameAr = String(full_name_ar).trim() || existing.full_name_ar;
    const cleanNameEn = String(full_name_en).trim() || existing.full_name_en;

    db.prepare(`
      UPDATE players
      SET full_name_ar = ?, full_name_en = ?, jersey_number = ?, position = ?,
          phone = ?, status = ?, goals = ?, assists = ?, matches_played = ?,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(
      cleanNameAr,
      cleanNameEn,
      jersey,
      position,
      String(phone || '').trim(),
      status,
      Math.max(0, Number(goals) || 0),
      Math.max(0, Number(assists) || 0),
      Math.max(0, Number(matches_played) || 0),
      playerId
    );

    const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(existing.team_id);
    recordAudit(db, {
      entity_type: 'roster',
      action: 'player_updated',
      team_id: existing.team_id,
      player_id: playerId,
      player_name: cleanNameAr,
      user: req.user,
      details_ar: `تم تحديث بيانات اللاعب ${cleanNameAr} في ${team.name_ar}.`,
      details_en: `Updated profile for ${cleanNameEn} in ${team.name_en}.`
    });

    const updated = db.prepare('SELECT * FROM players WHERE id = ?').get(playerId);
    res.json({
      player: updated,
      message_ar: 'تم تحديث بيانات اللاعب بنجاح.',
      message_en: 'Player profile updated successfully.'
    });
  });

  // Remove player from roster (Admin & Coach only)
  router.delete('/players/:id', authenticate, requireRoles(['admin', 'coach']), (req, res) => {
    const playerId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM players WHERE id = ?').get(playerId);
    if (!existing) {
      return res.status(404).json({
        error: 'PLAYER_NOT_FOUND',
        message_ar: 'اللاعب غير موجود.',
        message_en: 'Player not found.'
      });
    }
    if (!checkCoachTeamScope(req, res, existing.team_id)) return;

    const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(existing.team_id);
    db.prepare('DELETE FROM players WHERE id = ?').run(playerId);

    recordAudit(db, {
      entity_type: 'roster',
      action: 'player_removed',
      team_id: existing.team_id,
      player_id: playerId,
      player_name: existing.full_name_ar,
      user: req.user,
      details_ar: `تمت إزالة اللاعب ${existing.full_name_ar} (#${existing.jersey_number}) من ${team.name_ar}.`,
      details_en: `Removed player ${existing.full_name_en} (#${existing.jersey_number}) from ${team.name_en}.`
    });

    const updatedTeam = db.prepare('SELECT * FROM teams WHERE id = ?').get(existing.team_id);
    res.json({
      team: formatTeam(db, updatedTeam),
      message_ar: 'تمت إزالة اللاعب من القائمة.',
      message_en: 'Player removed from roster.'
    });
  });

  // Transfer player between teams (Admin & Coach only; validates destination team capacity)
  router.post('/players/:id/transfer', authenticate, requireRoles(['admin', 'coach']), (req, res) => {
    const playerId = Number(req.params.id);
    const targetTeamId = Number(req.body?.target_team_id);

    if (!targetTeamId) {
      return res.status(400).json({
        error: 'VALIDATION_ERROR',
        message_ar: 'يرجى تحديد الفريق الوجهة.',
        message_en: 'Destination team is required.'
      });
    }

    try {
      db.exec('BEGIN IMMEDIATE;');
      const player = db.prepare('SELECT * FROM players WHERE id = ?').get(playerId);
      if (!player) {
        db.exec('ROLLBACK;');
        return res.status(404).json({
          error: 'PLAYER_NOT_FOUND',
          message_ar: 'اللاعب غير موجود.',
          message_en: 'Player not found.'
        });
      }
      if (!checkCoachTeamScope(req, res, player.team_id)) {
        db.exec('ROLLBACK;');
        return;
      }

      if (player.team_id === targetTeamId) {
        db.exec('ROLLBACK;');
        return res.status(400).json({
          error: 'SAME_TEAM',
          message_ar: 'اللاعب مسجل بالفعل في هذا الفريق.',
          message_en: 'Player is already registered in the destination team.'
        });
      }

      const sourceTeam = db.prepare('SELECT * FROM teams WHERE id = ?').get(player.team_id);
      const targetTeam = db.prepare('SELECT * FROM teams WHERE id = ?').get(targetTeamId);
      if (!targetTeam) {
        db.exec('ROLLBACK;');
        return res.status(404).json({
          error: 'TEAM_NOT_FOUND',
          message_ar: 'الفريق الوجهة غير موجود.',
          message_en: 'Destination team not found.'
        });
      }

      const { cnt: targetCount } = db
        .prepare('SELECT COUNT(*) AS cnt FROM players WHERE team_id = ?')
        .get(targetTeamId);

      if (targetCount >= targetTeam.max_players) {
        db.exec('ROLLBACK;');
        return res.status(400).json({
          error: 'DESTINATION_TEAM_FULL',
          message_ar: `لا يمكن نقل اللاعب: قائمة ${targetTeam.name_ar} مكتملة (${targetTeam.max_players}/${targetTeam.max_players} لاعبين).`,
          message_en: `Cannot transfer player: ${targetTeam.name_en} roster is full (${targetTeam.max_players}/${targetTeam.max_players} players).`
        });
      }

      // Resolve jersey number conflict in destination team if needed
      let newJersey = player.jersey_number;
      const conflict = db
        .prepare('SELECT id FROM players WHERE team_id = ? AND jersey_number = ?')
        .get(targetTeamId, newJersey);
      if (conflict) {
        const taken = new Set(
          db
            .prepare('SELECT jersey_number FROM players WHERE team_id = ?')
            .all(targetTeamId)
            .map((r) => r.jersey_number)
        );
        for (let n = 1; n <= 99; n++) {
          if (!taken.has(n)) {
            newJersey = n;
            break;
          }
        }
      }

      db.prepare(`
        UPDATE players
        SET team_id = ?, jersey_number = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(targetTeamId, newJersey, playerId);

      recordAudit(db, {
        entity_type: 'roster',
        action: 'player_transferred',
        team_id: sourceTeam.id,
        target_team_id: targetTeam.id,
        player_id: playerId,
        player_name: player.full_name_ar,
        user: req.user,
        details_ar: `تم نقل اللاعب ${player.full_name_ar} من ${sourceTeam.name_ar} إلى ${targetTeam.name_ar} (رقم القميص #${newJersey}).`,
        details_en: `Transferred ${player.full_name_en} from ${sourceTeam.name_en} to ${targetTeam.name_en} (Jersey #${newJersey}).`
      });

      db.exec('COMMIT;');

      const updatedPlayer = db.prepare('SELECT * FROM players WHERE id = ?').get(playerId);
      const updatedSource = db.prepare('SELECT * FROM teams WHERE id = ?').get(sourceTeam.id);
      const updatedTarget = db.prepare('SELECT * FROM teams WHERE id = ?').get(targetTeam.id);

      res.json({
        player: updatedPlayer,
        source_team: formatTeam(db, updatedSource),
        target_team: formatTeam(db, updatedTarget),
        message_ar: `تم نقل اللاعب إلى ${targetTeam.name_ar} بنجاح.`,
        message_en: `Player transferred to ${targetTeam.name_en} successfully.`
      });
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // ignore
      }
      if (String(err.message).includes('TEAM_ROSTER_FULL')) {
        return res.status(400).json({
          error: 'DESTINATION_TEAM_FULL',
          message_ar: 'قائمة الفريق الوجهة مكتملة (7/7 لاعبين).',
          message_en: 'Destination team roster is full (7/7 players).'
        });
      }
      throw err;
    }
  });

  return router;
}
