import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, storedHash) {
  const [salt, key] = storedHash.split(':');
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(key, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function createDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      full_name_ar TEXT NOT NULL,
      full_name_en TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'coach', 'player')),
      team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
      has_chosen_team INTEGER NOT NULL DEFAULT 0,
      player_id INTEGER REFERENCES players(id) ON DELETE SET NULL,
      avatar_filename TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS teams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      name_ar TEXT NOT NULL,
      name_en TEXT NOT NULL,
      max_players INTEGER NOT NULL DEFAULT 7 CHECK (max_players = 7),
      primary_color TEXT NOT NULL,
      secondary_color TEXT NOT NULL,
      logo_filename TEXT,
      placeholder_logo_url TEXT NOT NULL,
      coach_name_ar TEXT NOT NULL,
      coach_name_en TEXT NOT NULL,
      founded_year INTEGER NOT NULL,
      description_ar TEXT NOT NULL,
      description_en TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS players (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
      full_name_ar TEXT NOT NULL,
      full_name_en TEXT NOT NULL,
      jersey_number INTEGER NOT NULL CHECK (jersey_number BETWEEN 1 AND 99),
      position TEXT NOT NULL CHECK (position IN ('GK', 'DEF', 'MID', 'FWD')),
      phone TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'injured', 'suspended')),
      goals INTEGER NOT NULL DEFAULT 0,
      assists INTEGER NOT NULL DEFAULT 0,
      matches_played INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(team_id, jersey_number)
    );

    -- Database-level enforcement of independent 7-player roster limit per team
    CREATE TRIGGER IF NOT EXISTS enforce_team_max_players_insert
    BEFORE INSERT ON players
    BEGIN
      SELECT CASE
        WHEN (SELECT COUNT(*) FROM players WHERE team_id = NEW.team_id) >=
             (SELECT max_players FROM teams WHERE id = NEW.team_id)
        THEN RAISE(ABORT, 'TEAM_ROSTER_FULL')
      END;
    END;

    CREATE TRIGGER IF NOT EXISTS enforce_team_max_players_transfer
    BEFORE UPDATE OF team_id ON players
    WHEN NEW.team_id != OLD.team_id
    BEGIN
      SELECT CASE
        WHEN (SELECT COUNT(*) FROM players WHERE team_id = NEW.team_id) >=
             (SELECT max_players FROM teams WHERE id = NEW.team_id)
        THEN RAISE(ABORT, 'TEAM_ROSTER_FULL')
      END;
    END;

    CREATE TABLE IF NOT EXISTS matches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      home_team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
      away_team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
      match_date TEXT NOT NULL,
      venue_ar TEXT NOT NULL,
      venue_en TEXT NOT NULL,
      venue_lat REAL,
      venue_lng REAL,
      venue_map_url TEXT,
      draw_json TEXT,
      draw_at TEXT,
      status TEXT NOT NULL CHECK (status IN ('upcoming', 'completed')),
      home_score INTEGER,
      away_score INTEGER,
      stats_json TEXT,
      report_ar TEXT,
      report_en TEXT
    );

    CREATE TABLE IF NOT EXISTS announcements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
      title_ar TEXT NOT NULL,
      title_en TEXT NOT NULL,
      body_ar TEXT NOT NULL,
      body_en TEXT NOT NULL,
      author_name_ar TEXT NOT NULL,
      author_name_en TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type TEXT NOT NULL CHECK (entity_type IN ('roster', 'logo')),
      action TEXT NOT NULL,
      team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
      target_team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
      player_id INTEGER,
      player_name TEXT,
      performed_by_user_id INTEGER NOT NULL REFERENCES users(id),
      performed_by_name TEXT NOT NULL,
      performed_by_role TEXT NOT NULL,
      details_ar TEXT NOT NULL,
      details_en TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS user_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      target_user_id INTEGER,
      target_username TEXT,
      performed_by_user_id INTEGER NOT NULL,
      performed_by_name TEXT NOT NULL,
      performed_by_role TEXT NOT NULL,
      details_ar TEXT NOT NULL,
      details_en TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
      deleted INTEGER NOT NULL DEFAULT 0,
      deleted_by_user_id INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_chat_room ON chat_messages(room, id);

    CREATE TABLE IF NOT EXISTS chat_reads (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      room TEXT NOT NULL,
      last_read_id INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, room)
    );

    CREATE TABLE IF NOT EXISTS match_attendance (
      match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('attending', 'not_attending')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (match_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      match_id INTEGER REFERENCES matches(id) ON DELETE CASCADE,
      team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
      announcement_id INTEGER REFERENCES announcements(id) ON DELETE CASCADE,
      title_ar TEXT NOT NULL,
      title_en TEXT NOT NULL,
      body_ar TEXT NOT NULL,
      body_en TEXT NOT NULL,
      read_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, id);
  `);

  const notifCols = db.prepare("PRAGMA table_info('notifications')").all().map((c) => c.name);
  if (!notifCols.includes('team_id')) {
    db.exec('ALTER TABLE notifications ADD COLUMN team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL;');
  }
  if (!notifCols.includes('announcement_id')) {
    db.exec('ALTER TABLE notifications ADD COLUMN announcement_id INTEGER REFERENCES announcements(id) ON DELETE CASCADE;');
  }

  const userCols = db.prepare("PRAGMA table_info('users')").all().map((c) => c.name);
  if (!userCols.includes('has_chosen_team')) {
    db.exec('ALTER TABLE users ADD COLUMN has_chosen_team INTEGER NOT NULL DEFAULT 0;');
    db.exec("UPDATE users SET has_chosen_team = 1 WHERE role = 'admin' OR team_id IS NOT NULL;");
  }
  if (!userCols.includes('avatar_filename')) {
    db.exec('ALTER TABLE users ADD COLUMN avatar_filename TEXT;');
  }
  if (!userCols.includes('player_id')) {
    db.exec('ALTER TABLE users ADD COLUMN player_id INTEGER REFERENCES players(id) ON DELETE SET NULL;');
    // Best-effort backfill linking existing user accounts to their player card
    db.exec(`
      UPDATE users
      SET player_id = (
        SELECT p.id FROM players p
        WHERE p.full_name_ar = REPLACE(REPLACE(REPLACE(users.full_name_ar, ' (لاعب)', ''), ' (مدرب)', ''), ' (مدير النظام)', '')
        LIMIT 1
      )
      WHERE player_id IS NULL AND role = 'player';
    `);
  }

  const matchCols = db.prepare("PRAGMA table_info('matches')").all().map((c) => c.name);
  if (!matchCols.includes('venue_lat')) {
    db.exec('ALTER TABLE matches ADD COLUMN venue_lat REAL;');
  }
  if (!matchCols.includes('venue_lng')) {
    db.exec('ALTER TABLE matches ADD COLUMN venue_lng REAL;');
  }
  if (!matchCols.includes('venue_map_url')) {
    db.exec('ALTER TABLE matches ADD COLUMN venue_map_url TEXT;');
  }
  if (!matchCols.includes('draw_json')) {
    db.exec('ALTER TABLE matches ADD COLUMN draw_json TEXT;');
  }
  if (!matchCols.includes('draw_at')) {
    db.exec('ALTER TABLE matches ADD COLUMN draw_at TEXT;');
  }

  const chatCols = db.prepare("PRAGMA table_info('chat_messages')").all().map((c) => c.name);
  if (!chatCols.includes('reply_to_id')) {
    db.exec('ALTER TABLE chat_messages ADD COLUMN reply_to_id INTEGER REFERENCES chat_messages(id) ON DELETE SET NULL;');
  }
  if (!chatCols.includes('image_filename')) {
    db.exec('ALTER TABLE chat_messages ADD COLUMN image_filename TEXT;');
  }
  if (!chatCols.includes('reactions_json')) {
    db.exec("ALTER TABLE chat_messages ADD COLUMN reactions_json TEXT NOT NULL DEFAULT '{}';");
  }
  if (!chatCols.includes('edited_at')) {
    db.exec('ALTER TABLE chat_messages ADD COLUMN edited_at TEXT;');
  }

  seedIfEmpty(db);
  ensureChatAccounts(db);
  return db;
}

// Adds demo player accounts for chat (idempotent, also runs on existing databases)
function ensureChatAccounts(db) {
  const teamId = (slug) => db.prepare('SELECT id FROM teams WHERE slug = ?').get(slug)?.id ?? null;
  const accounts = [
    ['player2', 'نايف الشهري (لاعب)', 'Naif Al-Shehri (Player)', 'player', 'tawasa'],
    ['player3', 'ماجد الحارثي (لاعب)', 'Majed Al-Harthi (Player)', 'player', 'khalfat'],
    ['coach2', 'فهد الدوسري (مدرب)', 'Fahad Al-Dosari (Coach)', 'coach', 'khalfat']
  ];
  const exists = db.prepare('SELECT id FROM users WHERE username = ?');
  const insert = db.prepare(
    'INSERT INTO users (username, password_hash, full_name_ar, full_name_en, role, team_id, has_chosen_team) VALUES (?, ?, ?, ?, ?, ?, 1)'
  );
  for (const [username, ar, en, role, slug] of accounts) {
    if (!exists.get(username)) {
      insert.run(username, hashPassword(role === 'coach' ? 'coach123' : 'player123'), ar, en, role, teamId(slug));
    }
  }
}

function seedIfEmpty(db) {
  const teamCount = db.prepare('SELECT COUNT(*) AS cnt FROM teams').get().cnt;
  if (teamCount > 0) return;

  const insertTeam = db.prepare(`
    INSERT INTO teams (
      slug, name_ar, name_en, max_players, primary_color, secondary_color,
      logo_filename, placeholder_logo_url, coach_name_ar, coach_name_en,
      founded_year, description_ar, description_en
    ) VALUES (?, ?, ?, 7, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
  `);

  const tawasaRes = insertTeam.run(
    'tawasa',
    'فريق الطواسه',
    'Al-Tawasa FC',
    '#0f766e',
    '#f59e0b',
    '/api/placeholders/tawasa.svg',
    'المدرب خالد العتيبي',
    'Coach Khaled Al-Otaibi',
    2021,
    'فريق سباعيات كرة القدم المتميز بالانضباط التكتيكي واللعب الجماعي.',
    'A 7-a-side football squad known for tactical discipline and teamwork.'
  );
  const tawasaId = Number(tawasaRes.lastInsertRowid);

  const khalfatRes = insertTeam.run(
    'khalfat',
    'فريق الخلفات',
    'Al-Khalfat FC',
    '#1d4ed8',
    '#38bdf8',
    '/api/placeholders/khalfat.svg',
    'المدرب فهد الدوسري',
    'Coach Fahad Al-Dosari',
    2020,
    'فريق هجومي سريع يعتمد على المهارات الفردية والضغط العالي.',
    'A fast-paced attacking 7-a-side team built on high press and flair.'
  );
  const khalfatId = Number(khalfatRes.lastInsertRowid);

  const insertUser = db.prepare(`
    INSERT INTO users (username, password_hash, full_name_ar, full_name_en, role, team_id, has_chosen_team)
    VALUES (?, ?, ?, ?, ?, ?, 1)
  `);

  const adminRes = insertUser.run(
    'admin',
    hashPassword('admin123'),
    'سلمان الحربي (مدير النظام)',
    'Salman Al-Harbi (System Admin)',
    'admin',
    null
  );
  const adminId = Number(adminRes.lastInsertRowid);

  insertUser.run(
    'coach',
    hashPassword('coach123'),
    'خالد العتيبي (مدرب)',
    'Khaled Al-Otaibi (Coach)',
    'coach',
    tawasaId
  );

  insertUser.run(
    'player',
    hashPassword('player123'),
    'سالم القحطاني (لاعب)',
    'Salem Al-Qahtani (Player)',
    'player',
    tawasaId
  );

  const insertPlayer = db.prepare(`
    INSERT INTO players (team_id, full_name_ar, full_name_en, jersey_number, position, phone, status, goals, assists, matches_played)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const tawasaPlayers = [
    ['سالم القحطاني', 'Salem Al-Qahtani', 1, 'GK', '0501112233', 'active', 0, 1, 8],
    ['نايف الشهري', 'Naif Al-Shehri', 4, 'DEF', '0502223344', 'active', 2, 3, 8],
    ['عبدالله الغامدي', 'Abdullah Al-Ghamdi', 5, 'DEF', '0503334455', 'active', 1, 2, 7],
    ['محمد الزهراني', 'Mohammed Al-Zahrani', 8, 'MID', '0504445566', 'active', 5, 6, 8],
    ['تركي المطيري', 'Turki Al-Mutairi', 10, 'FWD', '0505556677', 'active', 9, 4, 8],
    ['ياسر السبيعي', 'Yasser Al-Subaie', 7, 'MID', '0506667788', 'active', 4, 3, 6]
  ];
  for (const p of tawasaPlayers) {
    insertPlayer.run(tawasaId, ...p);
  }

  const khalfatPlayers = [
    ['عمر الشمري', 'Omar Al-Shammari', 1, 'GK', '0551112233', 'active', 0, 0, 8],
    ['راشد العنزي', 'Rashid Al-Anazi', 3, 'DEF', '0552223344', 'active', 1, 2, 8],
    ['بندر السهلي', 'Bandar Al-Sahli', 6, 'MID', '0553334455', 'active', 3, 5, 7],
    ['ماجد الحارثي', 'Majed Al-Harthi', 9, 'FWD', '0554445566', 'active', 8, 2, 8],
    ['سعد البقمي', 'Saad Al-Buqami', 11, 'FWD', '0555556677', 'injured', 4, 3, 5]
  ];
  for (const p of khalfatPlayers) {
    insertPlayer.run(khalfatId, ...p);
  }

  const insertMatch = db.prepare(`
    INSERT INTO matches (home_team_id, away_team_id, match_date, venue_ar, venue_en, status, home_score, away_score, stats_json, report_ar, report_en)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertMatch.run(
    tawasaId,
    khalfatId,
    '2026-12-18T20:30:00',
    'ملعب الواحة السباعي - الرياض',
    'Al-Waha 7s Arena - Riyadh',
    'completed',
    4,
    3,
    JSON.stringify({
      possessionHome: 54,
      possessionAway: 46,
      shotsHome: 14,
      shotsAway: 11,
      shotsOnTargetHome: 8,
      shotsOnTargetAway: 6,
      cornersHome: 5,
      cornersAway: 4,
      foulsHome: 7,
      foulsAway: 9,
      yellowCardsHome: 1,
      yellowCardsAway: 2,
      mvpAr: 'تركي المطيري (فريق الطواسه)',
      mvpEn: 'Turki Al-Mutairi (Al-Tawasa FC)'
    }),
    'مباراة مثيرة حسمها فريق الطواسه في الدقائق الأخيرة بفضل هدف تركي المطيري وتألق الحارس سالم القحطاني.',
    'A thrilling derby decided in the final minutes by Turki Al-Mutairi and key saves from Salem Al-Qahtani.'
  );

  insertMatch.run(
    khalfatId,
    tawasaId,
    '2026-12-10T19:45:00',
    'ملعب النخيل - جدة',
    'Al-Nakheel Pitch - Jeddah',
    'completed',
    2,
    2,
    JSON.stringify({
      possessionHome: 49,
      possessionAway: 51,
      shotsHome: 10,
      shotsAway: 12,
      shotsOnTargetHome: 5,
      shotsOnTargetAway: 5,
      cornersHome: 3,
      cornersAway: 6,
      foulsHome: 8,
      foulsAway: 6,
      yellowCardsHome: 2,
      yellowCardsAway: 1,
      mvpAr: 'ماجد الحارثي (فريق الخلفات)',
      mvpEn: 'Majed Al-Harthi (Al-Khalfat FC)'
    }),
    'تعادل إيجابي عادل بين الفريقين وسط أداء تكتيكي متوازن وتبادل للسيطرة في منتصف الملعب.',
    'An even 2-2 draw featuring balanced tactical play and midfield control from both sides.'
  );

  insertMatch.run(
    tawasaId,
    khalfatId,
    '2026-12-28T21:00:00',
    'ملعب الواحة السباعي - الرياض',
    'Al-Waha 7s Arena - Riyadh',
    'upcoming',
    null,
    null,
    JSON.stringify({
      possessionHome: 0,
      possessionAway: 0,
      shotsHome: 0,
      shotsAway: 0,
      shotsOnTargetHome: 0,
      shotsOnTargetAway: 0,
      cornersHome: 0,
      cornersAway: 0,
      foulsHome: 0,
      foulsAway: 0,
      yellowCardsHome: 0,
      yellowCardsAway: 0,
      mvpAr: 'يُحدد بعد المباراة',
      mvpEn: 'TBD after match'
    }),
    'المواجهة الحاسمة في ختام الدور الأول من بطولة السباعيات.',
    'Decisive first-round finale in the 7-a-side championship.'
  );

  const insertAnnouncement = db.prepare(`
    INSERT INTO announcements (team_id, title_ar, title_en, body_ar, body_en, author_name_ar, author_name_en)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  insertAnnouncement.run(
    tawasaId,
    'اعتماد القائمة الرسمية لفريق الطواسه',
    'Al-Tawasa FC Official Roster Update',
    'يتبقى مقعد واحد فقط في القائمة الرسمية لفريق الطواسه (6 من 7 لاعبين مسجلين). يرجى من الجهاز الفني استكمال التسجيل قبل المباراة القادمة.',
    'Only 1 roster slot remains for Al-Tawasa FC (6 of 7 registered). Coaching staff should finalize registration before the next match.',
    'سلمان الحربي',
    'Salman Al-Harbi'
  );

  insertAnnouncement.run(
    khalfatId,
    'تدريب استشفائي لفريق الخلفات',
    'Al-Khalfat FC Recovery Session',
    'يُعقد مران فريق الخلفات يوم الخميس الساعة 8 مساءً، مع متابعة حالة اللاعب سعد البقمي.',
    'Al-Khalfat FC training is scheduled for Thursday at 8:00 PM, including a fitness check for Saad Al-Buqami.',
    'فهد الدوسري',
    'Fahad Al-Dosari'
  );

  insertAnnouncement.run(
    null,
    'تحديث لوائح تسجيل اللاعبين والشعارات',
    'Updated Roster & Logo Regulations',
    'تلتزم جميع الفرق بالحد الأقصى المعتمد وهو 7 لاعبين لكل فريق، ولا يحق إلا لمدير النظام والمدرب المعتمد تعديل القوائم أو الشعارات.',
    'All teams must adhere to the strict 7-player roster limit. Only System Administrators and authorized Coaches may modify rosters or team logos.',
    'إدارة البطولة',
    'League Administration'
  );

  db.prepare(`
    INSERT INTO audit_logs (
      entity_type, action, team_id, player_name, performed_by_user_id,
      performed_by_name, performed_by_role, details_ar, details_en
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'roster',
    'roster_initialized',
    tawasaId,
    null,
    adminId,
    'Salman Al-Harbi (System Admin)',
    'admin',
    'تم تهيئة القوائم الأولية لفريق الطواسه (6/7) وفريق الخلفات (5/7).',
    'Initialized rosters for Al-Tawasa FC (6/7) and Al-Khalfat FC (5/7).'
  );
}
