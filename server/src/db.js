import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ageMinFromText } from './ageRestriction.js'

const dbPath =
  process.env.TODAY_DB_PATH?.trim() || path.join(process.cwd(), 'server', 'today.db')

fs.mkdirSync(path.dirname(dbPath), { recursive: true })

/** Built-in SQLite (Node ≥22.13)—no native `sqlite3` addon, avoids GLIBC/prebuild issues on hosts like Render. */
const db = new DatabaseSync(dbPath)

/** Match `sqlite3` default: FK checks off unless enabled. `node:sqlite` enables them by default, which breaks `INSERT OR REPLACE` and bulk deletes that the sync path relies on. */
db.exec('PRAGMA foreign_keys = OFF')

const run = (sql, params = []) => {
  try {
    const stmt = db.prepare(sql)
    const result = stmt.run(...params)
    return Promise.resolve({
      lastID: Number(result.lastInsertRowid ?? 0),
      changes: Number(result.changes ?? 0),
    })
  } catch (err) {
    return Promise.reject(err)
  }
}

const all = (sql, params = []) => {
  try {
    const stmt = db.prepare(sql)
    return Promise.resolve(stmt.all(...params))
  } catch (err) {
    return Promise.reject(err)
  }
}

const get = (sql, params = []) => {
  try {
    const stmt = db.prepare(sql)
    return Promise.resolve(stmt.get(...params))
  } catch (err) {
    return Promise.reject(err)
  }
}

/**
 * Sample events happen at realistic times of day: the next time the clock reaches
 * `hour:minute` (server local time), at least 30 minutes from now, so a "night tour"
 * isn't scheduled for 3 AM. Returns { startsAt, endsAt } as ISO strings. Each sample's
 * `schedule` is [hour, minute, durationHours].
 */
const nextAt = (hour, minute, durationHours) => {
  const start = new Date()
  start.setHours(hour, minute, 0, 0)
  if (start.getTime() < Date.now() + 30 * 60 * 1000) start.setDate(start.getDate() + 1)
  const end = new Date(start.getTime() + durationHours * 60 * 60 * 1000)
  return { startsAt: start.toISOString(), endsAt: end.toISOString() }
}

const seedEvents = [
  {
    id: 'seed-sunrise-harbor-run',
    title: 'Sunrise Harbor Run',
    description: 'Join a community-paced 5K run along the waterfront.',
    schedule: [8, 0, 2],
    cost: 0,
    imageUrl: 'https://images.unsplash.com/photo-1461896836934-ffe607ba8211?w=900&q=80',
    category: 'sports-fitness',
    location: 'Harbor Park',
    address: '110 Harbor Park Dr, Waterfront District',
  },
  {
    id: 'seed-downtown-jazz-night',
    title: 'Downtown Jazz Night',
    description: 'Enjoy live local jazz artists with open seating.',
    schedule: [20, 0, 3],
    cost: 15,
    imageUrl: 'https://images.unsplash.com/photo-1514525253161-7a46d19cd819?w=900&q=80',
    category: 'music-nightlife',
    ageMin: 21,
    location: 'Blue Room Club',
    address: '22 Main St, Downtown',
  },
  {
    id: 'seed-neighborhood-cleanup',
    title: 'Neighborhood Trail Cleanup',
    description: 'Join a volunteer team to help clean nearby city trails.',
    schedule: [10, 0, 2],
    cost: 0,
    imageUrl: 'https://images.unsplash.com/photo-1593113630400-ea4288922497?w=900&q=80',
    category: 'volunteering-community',
    location: 'Riverside Trail',
    address: '501 Riverside Trailhead, Greenway',
  },
  {
    id: 'seed-city-museum-tour',
    title: 'City Museum Night Tour',
    description: 'Take an after-hours guided tour through rotating exhibits.',
    schedule: [19, 0, 2],
    cost: 22,
    imageUrl: 'https://images.unsplash.com/photo-1518998053901-5348d3961a04?w=900&q=80',
    category: 'arts-culture',
    ageMin: 18,
    location: 'City Museum',
    address: '15 Museum Ave, Arts Quarter',
  },
  {
    id: 'seed-street-food-social',
    title: 'Street Food Social',
    description: 'Explore pop-up food stalls and local live performers.',
    schedule: [17, 30, 3],
    cost: 8,
    imageUrl: 'https://images.unsplash.com/photo-1504674900247-0877df9cc836?w=900&q=80',
    category: 'food-drink',
    location: 'Market Square',
    address: '300 Market Square, Central District',
  },
  {
    id: 'seed-startup-pitch-practice',
    title: 'Startup Pitch Practice Session',
    description: 'Practice short pitches and get peer feedback in a friendly setting.',
    schedule: [18, 30, 2],
    cost: 0,
    imageUrl: 'https://images.unsplash.com/photo-1556761175-4b46a572b786?w=900&q=80',
    category: 'entrepreneurship-startups',
    location: 'Launch House',
    address: '87 Innovation Blvd, Tech Park',
  },
]

/**
 * Makes sure every sample event exists and is upcoming. A sample whose start time has
 * passed moves to its next showing, and swipes on the old showing are cleared, the same
 * as on startup. Called on startup and by discover when an area has no real events, so
 * the fallback keeps working on a server that stays up for days.
 */
export const refreshSampleEvents = async () => {
  const nowIso = new Date().toISOString()
  for (const event of seedEvents) {
    const existing = await get('SELECT starts_at FROM events WHERE id = ?', [event.id])
    if (existing && existing.starts_at > nowIso) continue
    if (existing) {
      await run('DELETE FROM user_interactions WHERE event_id = ?', [event.id])
      await run('DELETE FROM user_event_attendance WHERE event_id = ?', [event.id])
    }
    const { startsAt, endsAt } = nextAt(...event.schedule)
    await run(
      `INSERT INTO events (
        id, title, description, starts_at, ends_at, cost, image_url, category, location, address,
        age_min
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET starts_at = excluded.starts_at, ends_at = excluded.ends_at`,
      [
        event.id,
        event.title,
        event.description,
        startsAt,
        endsAt,
        event.cost,
        event.imageUrl,
        event.category,
        event.location,
        event.address ?? event.location,
        event.ageMin ?? null,
      ],
    )
  }
}

const ensureColumn = async (table, column, definition) => {
  const columns = await all(`PRAGMA table_info(${table})`)
  const hasColumn = columns.some((item) => item.name === column)
  if (!hasColumn) {
    await run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
  }
}

export const initDb = async () => {
  await run(`
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      starts_at TEXT NOT NULL,
      ends_at TEXT NOT NULL,
      cost REAL,
      image_url TEXT NOT NULL,
      category TEXT NOT NULL,
      location TEXT NOT NULL,
      address TEXT
    )
  `)

  await ensureColumn('events', 'address', 'TEXT')
  await ensureColumn('events', 'latitude', 'REAL')
  await ensureColumn('events', 'longitude', 'REAL')
  await ensureColumn('events', 'tags', 'TEXT')
  await ensureColumn('events', 'source_url', 'TEXT')
  await ensureColumn('events', 'series_key', 'TEXT')
  await ensureColumn('events', 'age_min', 'INTEGER')
  // Which source an event came from ('ticketmaster' for now), so a sync only removes
  // events from the source it just asked. Rows saved before this column are Ticketmaster's.
  await ensureColumn('events', 'provider', 'TEXT')

  await run(`
    CREATE TABLE IF NOT EXISTS user_tag_scores (
      session_id TEXT NOT NULL,
      tag TEXT NOT NULL,
      score REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (session_id, tag)
    )
  `)

  await run(`
    CREATE TABLE IF NOT EXISTS user_preferences (
      session_id TEXT NOT NULL,
      category TEXT NOT NULL,
      weight INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (session_id, category)
    )
  `)

  // Sessions that finished onboarding. Choosing "no preference" saves no categories,
  // so this is how the app knows not to ask again.
  await run(`
    CREATE TABLE IF NOT EXISTS user_onboarding (
      session_id TEXT PRIMARY KEY,
      completed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `)

  await run(`
    CREATE TABLE IF NOT EXISTS user_interactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      action TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(session_id, event_id, action),
      FOREIGN KEY(event_id) REFERENCES events(id)
    )
  `)

  await run(`
    CREATE TABLE IF NOT EXISTS user_questionnaire_answers (
      session_id TEXT NOT NULL,
      question_id TEXT NOT NULL,
      answer INTEGER NOT NULL,
      categories_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (session_id, question_id)
    )
  `)

  await ensureColumn('user_questionnaire_answers', 'tags_json', 'TEXT')

  // One row per synced area (rounded location + radius) so repeat syncs within a
  // short window can skip calling the external providers.
  await run(`
    CREATE TABLE IF NOT EXISTS sync_areas (
      area_key TEXT PRIMARY KEY,
      synced_at TEXT NOT NULL
    )
  `)

  await run(`
    CREATE TABLE IF NOT EXISTS user_event_attendance (
      session_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      status TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (session_id, event_id),
      FOREIGN KEY(event_id) REFERENCES events(id)
    )
  `)

  // Accounts. Guest rows keep using session_id; a signed-in user's id is stored there too.
  await run(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      display_name TEXT,
      email TEXT,
      phone TEXT,
      created_at TEXT NOT NULL
    )
  `)

  await run(`
    CREATE TABLE IF NOT EXISTS auth_identities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      provider_subject TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(provider, provider_subject)
    )
  `)

  await run(`
    CREATE TABLE IF NOT EXISTS auth_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `)

  await run(`
    CREATE TABLE IF NOT EXISTS auth_challenges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL,
      destination TEXT NOT NULL,
      code_hash TEXT,
      link_hash TEXT,
      user_id TEXT,
      expires_at TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )
  `)

  await ensureColumn('auth_challenges', 'user_id', 'TEXT')
  await run(
    `CREATE INDEX IF NOT EXISTS auth_challenges_destination ON auth_challenges(channel, destination)`,
  )
  await run(`CREATE INDEX IF NOT EXISTS auth_challenges_link ON auth_challenges(link_hash)`)

  // Sample events are recreated on every start so their times stay relative to "now".
  // Remove the old copies (and any swipes on them) before re-seeding below. Real events
  // already stored don't stop this: the samples are the fallback for areas without any.
  const seedEventFilter = `SELECT id FROM events WHERE id LIKE 'seed-%'`
  await run(`DELETE FROM user_interactions WHERE event_id IN (${seedEventFilter})`)
  await run(`DELETE FROM user_event_attendance WHERE event_id IN (${seedEventFilter})`)
  await run(`DELETE FROM events WHERE id IN (${seedEventFilter})`)

  // One-time cleanup: Google Places "events" were nearby venues with made-up start
  // times, and their photo URLs embedded the API key. Remove any still stored.
  const googlePlacesEventFilter = `
    SELECT id FROM events
    WHERE image_url LIKE '%maps.googleapis.com/maps/api/place/photo%'
       OR source_url LIKE '%google.com/maps/search/%query_place_id%'`
  await run(`DELETE FROM user_interactions WHERE event_id IN (${googlePlacesEventFilter})`)
  await run(`DELETE FROM user_event_attendance WHERE event_id IN (${googlePlacesEventFilter})`)
  await run(`DELETE FROM events WHERE id IN (${googlePlacesEventFilter})`)

  await refreshSampleEvents()

  // Events without a description used to get this filler. The app now leaves the line out.
  await run(`UPDATE events SET description = '' WHERE description = ?`, [
    'Details for this event are available from the ticket or venue link.',
  ])

  // Ticketmaster's yes/no flag is not stored, so this only recovers 18+ and 21+
  // wording already saved on the event. The flag is applied on the next sync.
  const unlabeled = await all(`SELECT id, title, description FROM events WHERE age_min IS NULL`)
  for (const row of unlabeled) {
    const ageMin = ageMinFromText(`${row.title ?? ''} ${row.description ?? ''}`)
    if (ageMin == null) continue
    await run(`UPDATE events SET age_min = ? WHERE id = ? AND age_min IS NULL`, [ageMin, row.id])
  }

  // A door fee written as "under 21 + $3" used to match the 21+ pattern.
  const labeled = await all(`SELECT id, title, description FROM events WHERE age_min IS NOT NULL`)
  for (const row of labeled) {
    const text = `${row.title ?? ''} ${row.description ?? ''}`
    if (ageMinFromText(text) != null) continue
    if (!/\b(?:18|21)\s+\+\s*\$/i.test(text)) continue
    await run(`UPDATE events SET age_min = NULL WHERE id = ?`, [row.id])
  }
}

export { db, run, all, get }
