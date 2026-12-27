import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { startReminderScheduler } from './utils/reminders.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const { app, db, bus } = createApp({
  dbPath: process.env.TAWASA_DB || path.join(root, 'data', 'tawasa.db'),
  uploadsDir: process.env.TAWASA_UPLOADS || path.join(root, 'uploads', 'logos'),
  avatarsDir: process.env.TAWASA_AVATARS || path.join(root, 'uploads', 'avatars'),
  staticDir: path.resolve(root, '..', 'frontend', 'dist')
});

startReminderScheduler(db, bus);

const port = Number(process.env.PORT) || 4000;
app.listen(port, () => {
  console.log(`TAWASA API running on http://localhost:${port}`);
});
