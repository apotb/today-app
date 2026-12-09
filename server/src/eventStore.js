import { run } from './db.js'

/**
 * Saves normalized events (the shape `aggregateAndDedupeEvents` returns) to the shared
 * events table. New ids are inserted; an id already stored is updated in place, so the
 * same event synced again keeps its swipes and attendance.
 *
 * Every event source goes through here: today the Ticketmaster sync, and later the
 * collector (see "Collector integration" in README.md).
 */
export const saveEvents = async (events) => {
  for (const event of events) {
    await run(
      `INSERT INTO events (
        id, title, description, starts_at, ends_at, cost, image_url, category, location, address,
        latitude, longitude, tags, source_url, series_key, age_min, provider
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        description = excluded.description,
        starts_at = excluded.starts_at,
        ends_at = excluded.ends_at,
        cost = excluded.cost,
        image_url = excluded.image_url,
        category = excluded.category,
        location = excluded.location,
        address = excluded.address,
        latitude = excluded.latitude,
        longitude = excluded.longitude,
        tags = excluded.tags,
        source_url = excluded.source_url,
        series_key = excluded.series_key,
        age_min = excluded.age_min,
        provider = excluded.provider`,
      [
        event.id,
        event.title,
        event.description,
        event.startsAt,
        event.endsAt,
        event.cost,
        event.imageUrl,
        event.category,
        event.location,
        event.address ?? event.location,
        event.latitude ?? null,
        event.longitude ?? null,
        JSON.stringify(event.tags ?? []),
        event.sourceUrl ?? null,
        event.seriesKey ?? null,
        event.ageMin ?? null,
        event.provider ?? 'ticketmaster',
      ],
    )
  }
}
