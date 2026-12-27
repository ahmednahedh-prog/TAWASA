import { verifyToken } from '../auth.js';

// Returns the signed-in user (fresh from DB) if a valid Bearer token is present, otherwise null.
export function optionalUser(db, req) {
  const h = req.headers.authorization || '';
  const payload = h.startsWith('Bearer ') ? verifyToken(h.slice(7)) : null;
  if (!payload) return null;
  return db.prepare('SELECT id, username, role, team_id, full_name_ar, full_name_en FROM users WHERE id = ?').get(payload.id) || null;
}
