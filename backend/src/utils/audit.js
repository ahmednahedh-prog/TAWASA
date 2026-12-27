export function recordAudit(db, entry) {
  db.prepare(`
    INSERT INTO audit_logs (
      entity_type, action, team_id, target_team_id, player_id, player_name,
      performed_by_user_id, performed_by_name, performed_by_role, details_ar, details_en
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    entry.entity_type,
    entry.action,
    entry.team_id ?? null,
    entry.target_team_id ?? null,
    entry.player_id ?? null,
    entry.player_name ?? null,
    entry.user.id,
    entry.user.full_name_en || entry.user.username,
    entry.user.role,
    entry.details_ar,
    entry.details_en
  );
}
