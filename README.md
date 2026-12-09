# Today

Today is a full-stack local event discovery app with a Tinder-style swipe interface. It surfaces events happening in the next 48 hours near you, learns from your preferences and swipes, and keeps the events you like in a calendar view.

## How it works

1. **Onboarding:** the user allows location and picks from 10 broad interests (each covers one or more event categories), or taps "No preference" to start with everything in a random order.
2. **Home:** a swipe deck of events in the next 48 hours within the user's radius. Swipe right to save, left to skip, up for details. Each swipe updates the ranking and reorders the cards still in the deck. Above the deck, **Filter** narrows it to some of the 10 interests, and the vibe chips narrow it by mood: they drift slowly across the row, and a tap turns one on or off (the row can also be scrolled by hand). Left idle, the top card gives a small bounce now and then as a hint to swipe up for details. An event with several showings in the window (same series) is one card that lists those days (two days joined with "&", a longer run as a span) and the time, or "Varying times". Swiping it right asks which showings to save, and each one picked goes on the calendar at its own time; swiping it left skips them all.
3. **My Events:** an hour-by-hour calendar of saved events for the next 48 hours. Tap an event for details and add-to-calendar links, or its ✕ to remove it (this undoes the like, so the event returns to the Home deck). The **Past** view lists saved events from the last 14 days with "I went" and "Didn't go" buttons; the answers feed the ranking. A "Remind me" prompt turns on browser notifications for saved events starting within 3 hours (web only, while the app is open).
4. **Settings:** sign in, change location, distance unit (miles or km), radius, age-restricted events, and reminders, force a fresh event refresh, or reset account data and start over.

Today works without an account. Each browser gets a random guest id in `localStorage` (`today.session.id`), and preferences, swipes, attendance, and taste scores are tied to it. Signing in from Settings keeps that data and syncs it to the person's other devices. Location, radius, and age filters stay on the device.

### Accounts

Sign-in is optional. The methods that appear depend on which env vars are set:

- **Google** on the website, the iOS app, and later Android.
- **Apple** on the website and iOS. Hidden on Android.
- **Email** via Resend: a 6-digit code and a link. The link opens the website (`/auth/email`). The iOS app uses the code, because a link from Mail opens Safari.
- **Phone** via Twilio: a 6-digit text code. A 10-digit number is treated as a US number.

Google, Apple, and email with the same verified address are one account. A phone number stays separate until it is added while signed in. If that sign-in already belongs to someone else, linking stops instead of merging two people.

The first successful sign-in on a device sends the guest id once. The API copies that guest's rows onto the user and deletes the guest copies: preferences keep the higher weight, swipes are unioned (the account wins if both swiped the same event), attendance keeps the account's status, and taste scores are added.

Later requests send `Authorization: Bearer`. The API uses the user id from that token and ignores `sessionId`. Guest requests keep sending `sessionId`. Tokens last 30 days, are stored only as a hash, and live in `localStorage` (`today.auth.token`). Sign out drops the token and starts a new guest id on that device. Reset clears preferences, swipes, attendance, and taste for whoever is active, and does not delete the login.

## System architecture

- **Frontend:** React + TypeScript (Vite), hosted on Vercel as a static site.
- **Backend:** Node.js + Express REST API, hosted separately (Render). Input validation uses `zod`.
- **Database:** SQLite via Node's built-in `node:sqlite` (requires **Node 22.13+**). Default file: `server/today.db`.
- **Event data:** Ticketmaster Discovery API. Without a key, the app shows 6 built-in sample events.

### Event pipeline

1. The frontend calls `POST /api/events/sync` with the user's location and radius.
2. If that area (location rounded to ~1 km, plus radius) was synced in the last **30 minutes**, the server skips the provider call and reuses stored events.
3. Otherwise it fetches from Ticketmaster, normalizes the results, and merges duplicates (same title and venue around the same time). Each event gets a stable `evt_...` id.
4. Events are upserted into the shared `events` table. Events that have ended and that nobody swiped on are pruned. Events with swipes are kept so saved events and swipe history aren't lost.
5. `GET /api/events/discover` returns upcoming events within the user's radius that they haven't swiped on yet, ranked for that user. Once a user swipes on one showing of an event, its other showings within 3 days are left out too. The built-in sample events only appear when there are no real events near the user at all.

### Ranking

Events are sorted by a preference score built from:

- the categories picked during onboarding: a flat boost of 100, so a few swipes can outweigh it
- swipe history on that category: likes add, dislikes subtract
- attendance: attended adds, missed subtracts
- taste learned from swipes, within a category: genre, subgenre, time of day (morning, afternoon, evening, night), and price (free, under $25, under $75, $75+)

A like adds 1 to each of that event's taste signals, a dislike subtracts 1, and undo reverses it. Marking attended adds 2; missed subtracts 1. The same signals on later events pick up that score. Ties are broken in a random order that stays the same for that user all day, so a user with no preference starts with a shuffled deck.

One card in every 4 comes from events the user hasn't shown interest in (score 0 or below, least disliked first), so swipes keep teaching the ranking about other kinds of events.

## Folder structure

```txt
today-app/
  server/src/
    index.js             Express app and all API routes
    auth.js              Sign-in, sessions, and guest merge
    db.js                SQLite setup, schema, sample events
    eventsProvider.js    Ticketmaster fetch + normalization
    eventAggregation.js  Merge/dedupe across sources, stable ids, image fallbacks
    categoryTags.js      Category ids and their default tags
    taste.js             Genre, time, and price signals learned from swipes
    geo.js               Distance helpers
    titleClean.js        Strips dates/times out of event titles
    env.js               Loads .env.local for local development
  src/
    api/client.ts        Typed API client
    pages/               Home, MyEvents, Onboarding, Settings
    components/          SwipeCard, EventExpandPage, EventCalendar, PreferenceQuiz, Layout, ...
    lib/                 Session, location, settings, formatting, calendar links
    types/models.ts      Shared frontend types and category list
    assets/logo.png
  public/                favicon and home-screen icon
```

The category list exists in two places that must stay in sync: `server/src/categoryTags.js` (server) and `CATEGORY_OPTIONS` in `src/types/models.ts` (frontend).

## API

Base URL locally: `http://localhost:4000/api`

| Method & path | Purpose |
|---|---|
| `GET /health` | Health check, returns `{ "ok": true }`. |
| `GET /debug/providers` | Shows whether the Ticketmaster key is loaded. |
| `GET /preferences/:sessionId` | Saved categories for a session, and `onboarded` (true once onboarding is finished, including with no preference). |
| `POST /preferences` | Save onboarding categories: `{ sessionId, categories }`. An empty `categories` means no preference. A bearer token saves for the signed-in user instead. |
| `POST /account/reset` | Delete this session's preferences, swipes, attendance, and taste scores: `{ sessionId }`. Shared events stay. A bearer token resets the signed-in user instead. |
| `GET /auth/providers` | Which sign-in methods are configured. |
| `GET /auth/me` | The signed-in user. Requires a bearer token. |
| `POST /auth/logout` | Delete the current session token. |
| `POST /auth/google` | `{ idToken, guestSessionId? }`. Verifies a Google ID token and returns `{ token, user }`. |
| `POST /auth/apple` | `{ idToken, fullName?, guestSessionId? }`. Verifies an Apple identity token. |
| `POST /auth/email/start` | `{ email }`. Sends a code and a link. |
| `POST /auth/email/verify` | `{ email, code }` or `{ token }`, plus optional `guestSessionId`. |
| `POST /auth/phone/start` | `{ phone }`. Sends a text code. |
| `POST /auth/phone/verify` | `{ phone, code, guestSessionId? }`. |
| `POST /auth/link/:provider` | Attach Google, Apple, email, or phone to the signed-in user. Email and phone send a code; verify with the routes above. |
| `POST /events/sync` | Fetch events for an area: `{ sessionId, location: { latitude, longitude }, radius, unit, force? }`. Returns `cached: true` when the area was synced in the last 30 minutes; `force: true` skips the cache. |
| `GET /events/discover` | Ranked feed. Query: `sessionId`, `latitude`, `longitude`, `radius`, `unit` (`miles` or `km`, default 25 miles). |
| `POST /interactions` | Save a swipe: `{ sessionId, eventId, action: "like" \| "dislike" }`. Send `eventIds` (an array) in place of `eventId` to save several showings of one event in one swipe; taste scores count it once. |
| `POST /interactions/undo` | Undo a swipe (same body as `/interactions`). The event returns to the feed and its taste scores are reversed. |
| `POST /attendance` | Save attendance: `{ sessionId, eventId, status: "attended" \| "missed" }`. Changing the answer reverses the earlier answer's taste scores. |
| `GET /events/:eventId` | Single event. |
| `GET /events/:eventId/calendar.ics` | One event as an Apple Calendar file. |
| `GET /my-events?sessionId=...` | Saved events for roughly the next 4 days, with `attendance_status`. |
| `GET /my-events/past?sessionId=...` | Saved events that ended in the last 14 days, newest first, with `attendance_status`. Sample events are left out. |

### Examples

```bash
# Save preferences
curl -X POST http://localhost:4000/api/preferences \
  -H "Content-Type: application/json" \
  -d '{ "sessionId": "today_123", "categories": ["sports-fitness", "arts-culture"] }'

# Sync events near Columbus, OH
curl -X POST http://localhost:4000/api/events/sync \
  -H "Content-Type: application/json" \
  -d '{ "sessionId": "today_123", "location": { "latitude": 39.96, "longitude": -83.0 }, "radius": 25, "unit": "miles" }'

# Get the feed
curl "http://localhost:4000/api/events/discover?sessionId=today_123&latitude=39.96&longitude=-83.0&radius=25&unit=miles"

# Swipe right
curl -X POST http://localhost:4000/api/interactions \
  -H "Content-Type: application/json" \
  -d '{ "sessionId": "today_123", "eventId": "event-id-here", "action": "like" }'

# Mark attended
curl -X POST http://localhost:4000/api/attendance \
  -H "Content-Type: application/json" \
  -d '{ "sessionId": "today_123", "eventId": "event-id-here", "status": "attended" }'
```

## Database schema

| Table | Holds |
|---|---|
| `events` | All synced events, shared by every user: id, title, description, `starts_at`, `ends_at`, `cost` (null = price not listed), `image_url`, category, location, address, latitude, longitude, tags (JSON, including `genre:`, `subgenre:`, `time:`, and `price:` signals), `source_url`, `series_key`, `age_min` (18, 21, or empty when the event is not age-restricted). |
| `user_preferences` | Categories picked at onboarding, per session. Each counts the same. |
| `user_onboarding` | Sessions that finished onboarding (needed for "no preference", which saves no categories). |
| `user_questionnaire_answers` | Leftover from the removed onboarding quiz. No longer written or read. |
| `user_tag_scores` | Per-session scores for genre, time-of-day, and price signals, updated by swipes and attendance. |
| `user_interactions` | Swipes (`like`, `dislike`) and `attended`, unique per session/event/action. |
| `user_event_attendance` | Attendance status (`attended` / `missed`) per session and event. |
| `sync_areas` | Last sync time per area, for the 30-minute cache. |
| `users` | Accounts: `usr_...` id, display name, verified email, phone. |
| `auth_identities` | Google, Apple, email, or phone subject attached to a user. |
| `auth_sessions` | Hashed bearer tokens and expiry. |
| `auth_challenges` | Hashed email or SMS codes, optional magic-link hash, expiry, and attempts. |

New columns and tables are added automatically on startup (`initDb` in `db.js`).

## Run locally

1. Install **Node 22.13+**, then dependencies:

   ```bash
   npm install
   ```

2. Optional, for real events: copy `.env.example` to `.env.local` and set `TICKETMASTER_API_KEY` (free at developer.ticketmaster.com). `.env.local` is gitignored and loaded automatically by `server/src/env.js`.

3. Run frontend and backend together:

   ```bash
   npm run dev
   ```

   - Frontend: [http://localhost:5173](http://localhost:5173) (proxies `/api` to the backend)
   - Backend: [http://localhost:4000](http://localhost:4000)
   - Backend only: `npm run dev:server`

4. Check the key is loaded: [http://localhost:4000/api/debug/providers](http://localhost:4000/api/debug/providers)

**Testing on a phone or iPad:** browsers only allow location on `https://` pages or `localhost`, so opening `http://<computer-ip>:5173` will block the location prompt. Use an HTTPS tunnel (ngrok, Cloudflare Tunnel) pointed at port 5173; `vite.config.ts` already allows any host for this.

## Deploy (Vercel frontend + Render API)

The Vercel project is only the static frontend. The API runs on a Node host (Render).

### Render

1. In [Render](https://render.com): **New → Blueprint**, connect the repo, and apply `render.yaml`.
2. In the service's **Environment**, add `TICKETMASTER_API_KEY`.
3. Wait for deploy, then open `https://<your-service>.onrender.com/api/health` and confirm `{"ok":true}`.

### Vercel

1. In the project's **Environment variables**, set `VITE_API_BASE` = `https://<your-service>.onrender.com/api`.
2. **Redeploy** so the build picks it up.

### Notes

- `render.yaml` attaches a 1 GB disk at `/var/data` and sets `TODAY_DB_PATH=/var/data/today.db`, so the database survives restarts and redeploys. Render disks need a paid instance; on the free tier, remove the `disk` block and `TODAY_DB_PATH`, and expect the database to reset on every restart.
- Free services **sleep** when idle; the first request can take 30–60s.
- Build out of memory: keep the build command `npm ci --omit=dev` (see `render.yaml`).
- Node version: the API needs **Node 22.13+**; `render.yaml` sets `NODE_VERSION=22`.
- Still stuck: check Render → your service → **Logs** for the failing build or deploy.

### Environment variables

| Variable | Where | Purpose |
|---|---|---|
| `TICKETMASTER_API_KEY` | Server | Real event data. Optional; without it, sample events are shown. |
| `PORT` | Server | Set automatically by most hosts (defaults to `4000`). |
| `TODAY_DB_PATH` | Server | Optional absolute path to the SQLite file. |
| `VITE_API_BASE` | Frontend build | API base URL ending in `/api`. Defaults to `/api` (Vite dev proxy). |
| `AUTH_SECRET` | Server | HMAC key for session tokens and one-time codes. Required for every sign-in method. |
| `PUBLIC_APP_URL` | Server | Website origin for email links, no trailing slash. Locally `http://localhost:5173`. |
| `GOOGLE_CLIENT_ID` | Server | Web OAuth client id. Audience for Google ID tokens. Comma-separated if you have more than one. |
| `GOOGLE_IOS_CLIENT_ID` | Server | iOS OAuth client id. Also accepted as a token audience. |
| `APPLE_SERVICES_ID` | Server | Sign in with Apple Services ID for the website. |
| `APPLE_BUNDLE_ID` | Server | iOS bundle id accepted as an Apple token audience, in addition to `com.apotb.today` and `com.wdul.today`. |
| `RESEND_API_KEY` | Server | Sends sign-in email. |
| `EMAIL_FROM` | Server | From address Resend is allowed to send as. |
| `TWILIO_ACCOUNT_SID` | Server | Twilio account. |
| `TWILIO_AUTH_TOKEN` | Server | Twilio auth token. |
| `TWILIO_FROM` | Server | Twilio phone number the text is sent from. |
| `VITE_GOOGLE_CLIENT_ID` | Frontend build | Same web client id. Public. Required for the Google button. |
| `VITE_GOOGLE_IOS_CLIENT_ID` | Frontend build | Same iOS client id. Public. Required for the Google button in the iOS app. |
| `VITE_APPLE_SERVICES_ID` | Frontend build | Same Apple Services ID. Public. Required for the Apple button on the website. |

Put both server and `VITE_` values in `.env.local`. The API loads that file, and Vite exposes only the `VITE_` names to the website.

Until a method's env vars are set, its button is hidden. `GET /api/auth/providers` shows which ones the API will accept.

### Google, Apple, Resend, and Twilio

These accounts are created outside the repo.

**Google** ([Cloud Console](https://console.cloud.google.com/apis/credentials)): an OAuth web client for the website origin (and `http://localhost:5173`), plus an iOS client whose bundle id matches the app (`com.apotb.today` in `capacitor.config.ts`; the Xcode target is currently `com.wdul.today`). Set `GOOGLE_CLIENT_ID` / `VITE_GOOGLE_CLIENT_ID` to the web client, and `GOOGLE_IOS_CLIENT_ID` / `VITE_GOOGLE_IOS_CLIENT_ID` to the iOS client. In `ios/App/App/Info.plist`, replace `REPLACE_WITH_IOS_CLIENT_ID` with the iOS client id and `REPLACE_WITH_REVERSED_IOS_CLIENT_ID` with the reversed client id (`com.googleusercontent.apps.` followed by the id's prefix).

**Apple** (Apple Developer): turn on Sign in with Apple for the app id, and create a Services ID for the website. Register the domain and the return URL `https://<your-site>/auth/apple` (and `http://localhost:5173/auth/apple` for local popup sign-in). Set `APPLE_SERVICES_ID` and `VITE_APPLE_SERVICES_ID` to that Services ID. The iOS app uses the system sheet; its identity token audience is the app's bundle id. `ios/App/App/App.entitlements` already requests the Sign in with Apple capability.

**Resend**: an API key and a verified from-address. Set `RESEND_API_KEY`, `EMAIL_FROM`, and `PUBLIC_APP_URL`.

**Twilio**: an account SID, auth token, and a from-number. Texts are rate-limited (3 per number per hour, 5 per IP per hour, 30 per hour overall) because each message costs money. Email sends are limited too. Codes expire in 10 minutes, links in 15, and a code allows 5 attempts.

## Event sources

Ticketmaster is currently the only source. New sources go in `fetchExternalEvents` in `server/src/eventsProvider.js`; results from multiple sources are merged and deduplicated automatically. The collector (below) is the planned second source.

- **Eventbrite** was removed: its public event search API was shut down in 2019–2020, and the current API only lists events owned by your own organization.
- **Google Places** was removed: it returned venues (not events) with made-up start times, and its photo URLs exposed the API key.

## Collector integration (planned)

The collector is a separate program that finds events on venue and local websites. It is not connected yet. This section is the plan, so the app side is ready when it is.

### How events get in

The collector runs on its own machine and **pushes** events to the API. The API never calls into the collector's network, so that machine stays private. The planned route is `POST /api/collector/events`, accepted only with a shared secret (`COLLECTOR_TOKEN` on the server, sent as `Authorization: Bearer <token>`).

On the server, pushed events follow the same path as Ticketmaster's:

1. Validate each event (zod).
2. `aggregateAndDedupeEvents` (`eventAggregation.js`) merges duplicates and assigns stable `evt_` ids.
3. `saveEvents` (`eventStore.js`) upserts them into the shared `events` table with `provider = 'collector'`.

### Event shape the collector sends

| Field | Notes |
|---|---|
| `title`, `description` | Plain text. |
| `startsAt`, `endsAt` | ISO 8601 in UTC. Convert from the venue's local time; `zonedTimeToIso` in `eventsProvider.js` does this. |
| `localTime` | Venue-local `HH:MM:SS`, used for the time-of-day taste tag. |
| `cost` | Lowest price as a number, `0` for free, `null` when the site doesn't say. Never guess `0`. |
| `category` | One of the ids in `server/src/categoryTags.js`. |
| `location`, `address` | Venue name and street address. |
| `latitude`, `longitude` | Required. Events without coordinates never reach the feed. |
| `imageUrl`, `sourceUrl` | The event's own page for `sourceUrl`. |
| `ageMin` | `18`, `21`, or `null`. |
| `genre`, `subgenre` | Optional, for taste tags (`buildTasteTags` in `taste.js`). |

### Open questions to settle while building it

- **Duplicates across sources.** Deduplication only compares events in the same batch. Ticketmaster syncs and collector pushes arrive separately, so an event both list under slightly different names or times becomes two cards. Incoming events need to be checked against stored events at the same venue and time.
- **Which source wins.** An upsert replaces every field, including `provider`. If a collector push overwrites a Ticketmaster event, Ticketmaster's cancellation cleanup (`vanishedEvents.js`, Ticketmaster only) stops covering it. Merging with the stored row (as `mergePair` does) avoids this.
- **Removing cancelled events.** The collector needs its own way to remove events a site stops listing, since the Ticketmaster cleanup won't touch them.
- **Sample events.** Any stored `evt_` event near the user counts as real, so once the collector covers an area, the sample events stop showing there.
