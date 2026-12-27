import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function loadJwtSecret() {
  if (process.env.TAWASA_JWT_SECRET) return process.env.TAWASA_JWT_SECRET;
  if (process.env.NODE_ENV === 'production') {
    const secretFile = path.join(path.dirname(process.env.TAWASA_DB || './data/tawasa.db'), '.jwt-secret');
    try {
      if (fs.existsSync(secretFile)) return fs.readFileSync(secretFile, 'utf8').trim();
      const generated = crypto.randomBytes(48).toString('hex');
      fs.mkdirSync(path.dirname(secretFile), { recursive: true });
      fs.writeFileSync(secretFile, generated, { mode: 0o600 });
      console.warn('TAWASA_JWT_SECRET not set in production; generated and persisted a strong random secret.');
      return generated;
    } catch {
      return crypto.randomBytes(48).toString('hex');
    }
  }
  return 'tawasa-dev-secret-key-change-in-prod';
}

const DEFAULT_SECRET = loadJwtSecret();

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input) {
  const padded = input + '='.repeat((4 - (input.length % 4)) % 4);
  return Buffer.from(padded.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

export function signToken(payload, secret = DEFAULT_SECRET, expiresInSeconds = 86400) {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const body = base64UrlEncode(JSON.stringify({ ...payload, iat: now, exp: now + expiresInSeconds }));
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${header}.${body}.${signature}`;
}

export function verifyToken(token, secret = DEFAULT_SECRET) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const decoded = JSON.parse(base64UrlDecode(body));
    if (decoded.exp && decoded.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function authenticate(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
  if (!token) {
    return res.status(401).json({
      error: 'UNAUTHORIZED',
      message_ar: 'يرجى تسجيل الدخول للمتابعة.',
      message_en: 'Authentication required.'
    });
  }
  const decoded = verifyToken(token);
  if (!decoded) {
    return res.status(401).json({
      error: 'INVALID_TOKEN',
      message_ar: 'جلسة الدخول غير صالحة أو منتهية.',
      message_en: 'Invalid or expired session token.'
    });
  }

  // If db is attached on req, verify account still exists and password wasn't changed
  if (req.db) {
    const dbUser = req.db.prepare('SELECT * FROM users WHERE id = ?').get(decoded.id);
    if (!dbUser || (decoded.pwd_fp && dbUser.password_hash.slice(-12) !== decoded.pwd_fp)) {
      return res.status(401).json({
        error: 'ACCOUNT_REVOKED',
        message_ar: 'انتهت صلاحية الجلسة أو تم إلغاء الحساب. يرجى تسجيل الدخول مجدداً.',
        message_en: 'Session expired or account revoked. Please sign in again.'
      });
    }
    req.user = {
      id: dbUser.id,
      username: dbUser.username,
      role: dbUser.role,
      team_id: dbUser.team_id,
      has_chosen_team: Boolean(dbUser.has_chosen_team || dbUser.role === 'admin'),
      avatar_url: dbUser.avatar_filename ? `/api/uploads/avatars/${dbUser.avatar_filename}` : null,
      full_name_ar: dbUser.full_name_ar,
      full_name_en: dbUser.full_name_en
    };
    return next();
  }

  req.user = decoded;
  next();
}

export function requireRoles(allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: 'FORBIDDEN',
        message_ar: 'غير مصرح لك بهذا الإجراء. هذه الصلاحية مقتصرة على مدير النظام والمدرب المعتمد فقط.',
        message_en: 'Forbidden. Only System Administrators and authorized Coaches can perform this action.'
      });
    }
    next();
  };
}
