# Today

Today is a full-stack local event discovery app with a Tinder-style swipe interface. It surfaces events happening in the next 48 hours near you, learns from your preferences and swipes, and keeps the events you like in a calendar view.

## How it works

1. **Onboarding:** the user allows location and picks interest categories.
2. **Home:** a swipe deck of events in the next 48 hours within the user's radius. Swipe right to save, left to skip, up for details. Each swipe updates the ranking and reorders the cards still in the deck.
3. **My Events:** an hour-by-hour calendar of saved events for the next 48 hours. Tap an event for details and add-to-calendar links, or its ✕ to remove it (this undoes the like, so the event returns to the Home deck). The **Past** view lists saved events from the last 14 days with "I went" and "Didn't go" buttons; the answers feed the ranking. A "Remind me" prompt turns on browser notifications for saved events starting within 3 hours (web only, while the app is open).
4. **Settings:** change location, distance unit (miles or km), radius, age-restricted events, and reminders, force a fresh event refresh, or reset account data and start over.

There are no accounts yet. Each browser gets a random session id stored in `localStorage` (`today.session.id`), and all preferences and swipes are tied to it.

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
5. `GET /api/events/discover` returns upcoming events within the user's radius that they haven't swiped on yet, ranked for that user. The built-in sample events only appear when there are no real events near the user at all.

### Ranking

Events are sorted by a preference score built from:

- the categories picked during onboarding (ranked by order picked)
- swipe history on that category: likes add, dislikes subtract
- attendance: attended adds, missed subtracts
- taste learned from swipes, within a category: genre, subgenre, time of day (morning, afternoon, evening, night), and price (free, under $25, under $75, $75+)

A like adds 1 to each of that event's taste signals, a dislike subtracts 1, and undo reverses it. Marking attended adds 2; missed subtracts 1. The same signals on later events pick up that score. Ties are broken by start time, then distance.

## Folder structure

```txt
today-app/
  server/src/
    index.js             Express app and all API routes
    db.js                SQLite setup, schema, sample events
    eventsProvider.js    Ticketmaster fetch + normalization
    eventAggregation.js  Merge/dedupe across sources, stable ids, image fallbacks
    eventStore.js        Saves events to the shared events table (every source)
    collectorIngest.js   Takes in events pushed by the collector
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
| `GET /preferences/:sessionId` | Saved categories for a session. |
| `POST /preferences` | Save onboarding categories: `{ sessionId, categories }`. |
| `POST /account/reset` | Delete this session's preferences, swipes, attendance, and taste scores: `{ sessionId }`. Shared events stay. |
| `POST /events/sync` | Fetch events for an area: `{ sessionId, location: { latitude, longitude }, radius, unit, force? }`. Returns `cached: true` when the area was synced in the last 30 minutes; `force: true` skips the cache. |
| `GET /events/discover` | Ranked feed. Query: `sessionId`, `latitude`, `longitude`, `radius`, `unit` (`miles` or `km`, default 25 miles). |
| `POST /interactions` | Save a swipe: `{ sessionId, eventId, action: "like" \| "dislike" }`. |
| `POST /interactions/undo` | Undo a swipe (same body as `/interactions`). The event returns to the feed and its taste scores are reversed. |
| `POST /attendance` | Save attendance: `{ sessionId, eventId, status: "attended" \| "missed" }`. Changing the answer reverses the earlier answer's taste scores. |
| `GET /events/:eventId` | Single event. |
| `GET /events/:eventId/calendar.ics` | One event as an Apple Calendar file. |
| `GET /my-events?sessionId=...` | Saved events for roughly the next 4 days, with `attendance_status`. |
| `GET /my-events/past?sessionId=...` | Saved events that ended in the last 14 days, newest first, with `attendance_status`. Sample events are left out. |
| `POST /collector/events` | Events pushed by the collector, with `Authorization: Bearer <COLLECTOR_TOKEN>`. See "Collector events" below. |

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
| `events` | All synced events, shared by every user: id, title, description, `starts_at`, `ends_at`, `cost` (null = price not listed), `image_url`, category, location, address, latitude, longitude, tags (JSON, including `genre:`, `subgenre:`, `time:`, and `price:` signals), `source_url`, `series_key`, `age_min` (18, 21, or empty when the event is not age-restricted), `provider` (`ticketmaster` or `collector`), `time_known` (0 when the source gave only a date; those stay out of the feed for now), `collector_area` (the collector's area id, like `columbus-oh`). |
| `collector_syncs` | The last collector delivery accepted per collector area. |
| `user_preferences` | Categories picked at onboarding, with a weight per session. |
| `user_questionnaire_answers` | Leftover from the removed onboarding quiz. No longer written or read. |
| `user_tag_scores` | Per-session scores for genre, time-of-day, and price signals, updated by swipes and attendance. |
| `user_interactions` | Swipes (`like`, `dislike`) and `attended`, unique per session/event/action. |
| `user_event_attendance` | Attendance status (`attended` / `missed`) per session and event. |
| `sync_areas` | Last sync time per area, for the 30-minute cache. |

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
| `COLLECTOR_TOKEN` | Server | Secret key the collector sends with its events. Optional; without it, `POST /api/collector/events` is off. |
| `VITE_API_BASE` | Frontend build | API base URL ending in `/api`. Defaults to `/api` (Vite dev proxy). |

## Event sources

- **Ticketmaster**, fetched when an area syncs. New fetched sources go in `fetchExternalEvents` in `server/src/eventsProvider.js`; results from multiple fetched sources are merged and deduplicated automatically.
- **The collector**, pushed (see "Collector events" below).
- **Eventbrite** was removed: its public event search API was shut down in 2019–2020, and the current API only lists events owned by your own organization.
- **Google Places** was removed: it returned venues (not events) with made-up start times, and its photo URLs exposed the API key.

## Collector events

The collector (repo `we-dont-use-linux/today-collector`) is a separate program that finds events on venue and city-calendar websites. It runs on its own machine and **pushes** events to `POST /api/collector/events`; the API never calls into the collector's network, so that machine stays private. The full format is in the collector's `CONTRACT.md` ("Sending events to Today"), which is the source of truth.

**Turning it on:** set `COLLECTOR_TOKEN` (any long random value) here, and the same value as `COLLECTOR_SEND_TOKEN` on the collector. Without it the route answers 503. A wrong or missing key gets 401.

**Only what changed.** After each run the collector sends new and changed events, plus the ids of events that are gone (cancelled, moved, or dropped by one of its safety checks). Each delivery is numbered per collector area (`area.id`, like `columbus-oh`):

- `"changes"` is accepted only when its `sync.previousId` is the last number this server accepted for the area (`collector_syncs`). Otherwise (the database was reset, or a delivery went missing) the answer is 409, and the collector sends `"full"` instead.
- `"full"` saves every event and deletes the collector's other events for that area.
- Nothing anyone swiped on or marked attendance for is ever deleted, the same rule as for Ticketmaster's. Ended collector events are pruned on each delivery.

**How they're stored** (`collectorIngest.js`, then `saveEvents`):

- The id is `evt_` + the collector's id (`evt_col_1a2b...`): the feed only shows `evt_` events, and these never collide with Ticketmaster's ids, so a collector event can't overwrite a Ticketmaster row.
- `provider = 'collector'`, `collector_area` = the area id.
- The title is kept exactly as the collector sends it (its accuracy checks depend on the words).
- Tags: the category's tags, `time:` from the start time in the area's time zone, and `price:`.
- No picture: a category placeholder, as for Ticketmaster.
- Events without a time (`timeKnown: false`) are stored with `time_known = 0` and left out of `/api/events/discover` (and don't count as "real events" for the sample-events fallback) until the feed can show "Time not listed". Removing that filter is the switch.
- Events without coordinates are stored, but never reach the feed (as before).

**Testing it locally:** put `COLLECTOR_TOKEN=<a test value>` in `.env.local`, `npm run dev`, then in the collector folder, with `COLLECTOR_SEND_TOKEN` set to the same value: `npm run send -- --to http://localhost:4000/api --file events.json`.

### Still open

- **Duplicates across sources.** Deduplication only compares events in the same batch. A show both Ticketmaster and the collector list becomes two cards until incoming events are matched against stored events at the same place and time.
- **Saved events that are cancelled.** A cancelled collector event someone liked stays in their My Events (nothing swiped on is deleted).
