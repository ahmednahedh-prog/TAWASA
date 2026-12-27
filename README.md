# TAWASA 7s — Team Roster & Logo Management

Full-stack bilingual (Arabic RTL / English) mobile-responsive app for **فريق الطواسه** and **فريق الخلفات**.

- **Backend:** Node.js 24 + Express 5 + built-in `node:sqlite` (`backend/`)
- **Frontend:** React 19 + Vite (`frontend/`)

## Run

```powershell
npm.cmd --prefix backend install; npm.cmd --prefix frontend install
npm.cmd --prefix frontend run build      # build UI into frontend/dist
npm.cmd --prefix backend start           # http://localhost:4000 (API + UI)
```

Dev mode with hot reload: run `npm.cmd --prefix backend run dev` and `npm.cmd --prefix frontend run dev` (http://localhost:5173, proxies `/api`).

Tests: `npm.cmd --prefix backend test`

Demo accounts: `admin/admin123` (System Admin), `coach/coach123` (Coach — الطواسه), `coach2/coach123` (Coach — الخلفات), `player/player123` & `player2/player123` (الطواسه players), `player3/player123` (الخلفات player). Players are read-only for rosters/logos.
Data is stored in `backend/data/tawasa.db`; uploaded logos in `backend/uploads/logos/`. Delete the DB file to reseed.

## Roster rules (enforced server-side)

| Rule | Where enforced |
|---|---|
| Max 7 players per team, independently | API check inside `BEGIN IMMEDIATE` transaction **and** SQLite triggers (`enforce_team_max_players_insert/transfer`) |
| Only Admin / Coach can add, edit, remove, transfer | `requireRoles(['admin','coach'])` on every mutating route (HTTP 403 otherwise) |
| Transfer validates destination capacity | `POST /api/players/:id/transfer` → `DESTINATION_TEAM_FULL` |
| Unique jersey per team | DB `UNIQUE(team_id, jersey_number)`; transfers auto-pick a free number on conflict |
| Audit trail | `audit_logs` table: action, team(s), player, user, role, timestamp |

The UI disables **Add Player** and shows a "roster full" message at 7/7, and greys out full destination teams in the transfer dialog — but this is only for convenience; the backend is the source of truth.

## Logos

- `POST /api/teams/:id/logo` (multipart field `logo`) — upload or replace; `DELETE /api/teams/:id/logo` — revert to placeholder.
- PNG/JPG only, validated by **magic bytes** (not extension/MIME), max 2 MB, stored under random UUID filenames, served with `nosniff` + restrictive CSP. Old files are deleted on replace/remove.
- Every team API response includes `logo_url` (custom logo or generated SVG placeholder at `/api/placeholders/<slug>.svg`), so all screens (dashboard, team profile, match cards, match details, lineups, stats, reports, announcements, audit log) render logos via one `<TeamLogo>` component. Uploading a real logo later needs no code changes.

## Players chat

- Rooms: **General** (all signed-in users) and one **private room per team** (that team's players and coach; admins see all).
- Live updates via Server-Sent Events (`GET /api/chat/stream?token=`); access is re-checked on every event.
- `GET /api/chat/rooms`, `GET|POST /api/chat/rooms/:room/messages`, `DELETE /api/chat/messages/:id`.
- Max 1000 chars, 8 messages / 10 s per user. Authors can delete their own messages; admins/coaches can moderate rooms they have access to.

## Android Mobile App (Capacitor)

The web frontend is wrapped as a native Android project using **Capacitor** in `frontend/android/` (`appId: com.tawasa.matches`).

```powershell
# Rebuild web assets and sync into the Android project:
npm.cmd --prefix frontend run android:sync

# Open the project in Android Studio to build/run APK:
npm.cmd --prefix frontend run android:open
```

- When running inside the Android app, the **Login screen** includes a server URL setting (`إعدادات رابط الخادم`) defaulting to `http://192.168.221.64:4000` so you can connect to your PC on the same Wi-Fi or later switch to your production HTTPS domain without rebuilding the APK.
- Android permissions configured in `AndroidManifest.xml`: `INTERNET`, `ACCESS_COARSE_LOCATION`, `ACCESS_FINE_LOCATION` (for stadium map GPS), and cleartext HTTP allowed for local LAN testing.
- Custom emerald-and-gold football launcher icons (`mipmap-*`), adaptive foreground icon, splash screens, and PWA icons (`192`/`512`) are generated and applied.
- Hardware **Back button** navigation is wired via `@capacitor/app` (`team → teams`, `match → matches`, sub-tabs → `dashboard`, minimize on home).

### Production hosting (HTTPS) & Firebase Push (FCM)

1. **Deploy with Docker / Render:** `Dockerfile`, `render.yaml`, and `.env.example` are included. Health check endpoint: `GET /api/health`.
2. **Firebase Push Notifications (optional, for closed-app alerts):**
   - Backend already stores device tokens (`POST/DELETE /api/notifications/device-token`) and dispatches pushes for notifications, reminders, and chat messages whenever `FCM_SERVER_KEY` is set in the environment.
   - Add `google-services.json` to `frontend/android/app/` and install `@capacitor/push-notifications` when ready to enable live FCM on phones.
3. **Before publishing to Google Play:**
   - Switch `server.androidScheme` in `frontend/capacitor.config.json` to `https`, set `cleartextTrafficPermitted="false"` in `network_security_config.xml`, and remove `android:usesCleartextTraffic="true"` from `AndroidManifest.xml`.
   - Generate a signed release keystore and build a signed APK/AAB from Android Studio (**Build → Generate Signed Bundle / APK**).

## Match scheduling, notifications & attendance RSVP

- **System Admin (`admin`)** sees a **"إنشاء مباراة جديدة" (Schedule new match)** action card right on the Main Dashboard (and in the Matches tab).
- Creating a match (`POST /api/matches`) automatically:
  1. Creates the upcoming match between the selected teams with date/time, venue, and notes.
  2. Creates an inbox notification for **every subscriber** in `notifications` and pushes it **live** over SSE (`event: notification`).
  3. Publishes an announcement in the league news feed.
- Every signed-in subscriber sees a bell badge in the top bar, a banner on the Main Dashboard, and **تأكيد الحضور / اعتذار عن الحضور** (Confirm attending / Cannot attend) buttons directly on upcoming match cards and on the match details screen (`PUT /api/matches/:id/attendance`), with live-updating attendance counts and attendee lists.

## API summary

| Method | Path | Auth |
|---|---|---|
| POST | `/api/auth/login` | public |
| POST / DELETE | `/api/auth/avatar` (multipart `avatar`) | any signed-in user |
| POST | `/api/auth/choose-team` | first-time signed-in user |
| GET / POST / PUT / DELETE | `/api/users`, `/api/users/:id` | admin |
| GET | `/api/teams`, `/api/teams/:id` | any signed-in user |
| PUT | `/api/teams/:id` `{name_ar, name_en?, coach_name_ar, coach_name_en?}` | admin, coach |
| POST | `/api/teams/:teamId/players` | admin, coach |
| PUT / DELETE | `/api/players/:id` | admin, coach |
| POST | `/api/players/:id/transfer` `{target_team_id}` | admin, coach |
| POST / DELETE | `/api/teams/:id/logo` | admin, coach |
| GET | `/api/audit-logs?entity_type=roster\|logo&team_id=` | admin, coach |
| GET | `/api/matches`, `/api/matches/:id`, `/api/announcements` | any signed-in user |
| POST | `/api/matches` | admin |
| DELETE | `/api/matches/:id` `{reason: "postponed"\|"cancelled", note}` | admin |
| PUT | `/api/matches/:id/attendance` `{status: "attending"\|"not_attending"}` | any signed-in user |
| GET / POST | `/api/notifications`, `/api/notifications/read-all`, `/api/notifications/:id/read` | any signed-in user |
| POST | `/api/notifications/broadcast` `{title_ar, body_ar, team_id?}` | admin |
| DELETE | `/api/notifications/:id`, `/api/announcements/:id` | admin |

> Set `TAWASA_JWT_SECRET` in production. Coaches are currently authorized for both teams (role-based); scope a coach to their own team by checking `req.user.team_id` in `routes/players.js` / `routes/teams.js` if required.
