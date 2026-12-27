import { Router } from 'express';

export function createAuditRouter(db) {
  const router = Router();

  router.get('/', (req, res) => {
    const { entity_type, team_id } = req.query;
    let logs = [];

    if (entity_type !== 'users') {
      let query = `
        SELECT
          a.*,
          t1.name_ar AS team_name_ar,
          t1.name_en AS team_name_en,
          t2.name_ar AS target_team_name_ar,
          t2.name_en AS target_team_name_en
        FROM audit_logs a
        LEFT JOIN teams t1 ON a.team_id = t1.id
        LEFT JOIN teams t2 ON a.target_team_id = t2.id
        WHERE 1=1
      `;
      const params = [];

      if (entity_type && ['roster', 'logo'].includes(entity_type)) {
        query += ' AND a.entity_type = ?';
        params.push(entity_type);
      }

      if (team_id) {
        query += ' AND (a.team_id = ? OR a.target_team_id = ?)';
        params.push(Number(team_id), Number(team_id));
      }

      query += ' ORDER BY a.created_at DESC, a.id DESC LIMIT 200';
      logs = db.prepare(query).all(...params);
    }

    if (!team_id && (!entity_type || entity_type === 'users') && req.user?.role === 'admin') {
      const userRows = db
        .prepare('SELECT * FROM user_audit_logs ORDER BY created_at DESC, id DESC LIMIT 100')
        .all()
        .map((r) => ({
          ...r,
          id: `user-${r.id}`,
          entity_type: 'users',
          team_id: null
        }));
      logs = [...logs, ...userRows].sort((a, b) =>
        String(b.created_at).localeCompare(String(a.created_at))
      );
    }

    res.json({ logs: logs.slice(0, 200) });
  });

  return router;
}
