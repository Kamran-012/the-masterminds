# Driver hotspots and ride pooling (local RAG + Gemini)

Tells a driver where passengers are likely to be in the next hour, and which waiting
riders can share one auto or car. Code: `lib/driver-rag.js`, sample data in
`lib/driver-rag-demo.js`, panel in `public/driver-hotspots.js`, tests in
`test/driver-rag.test.js`.

## How it works

1. **Index (local).** On each request the backend reads the last 28 days of `rides`
   from Postgres and builds an in-memory index of *area x day type x 2-hour slot*
   profiles: pickups per hour, top destinations and vehicle mix. Areas are 23
   Biratnagar landmarks from `lib/biratnagar-landmarks.js`; a ride is placed in the
   nearest one within 2 km of its pickup pin (or by the pickup name when it has no pin).
   Day types are *weekday* and *Saturday* (Nepal's weekly holiday), in Nepal time
   (UTC+05:45) even though Vercel runs in UTC. Short local notes about when places
   get busy (`LOCAL_CONTEXT`) are indexed as documents too.
2. **Retrieve.** The profiles closest to *now* (time of day and day type) are retrieved,
   strongest evidence first. No hosted vector database is involved.
3. **Rank (rules).** For every area: expected rides in the next hour (history, local
   notes as a weak prior, plus riders waiting right now) divided by
   `1 + other available drivers within 1.5 km`, discounted by the drive time from the
   driver. The top 5 become the candidates.
4. **Pool.** Waiting requests (`status = 'searching'`, under 20 minutes old, autos and
   cars only) are grouped when pickups are within 800 m, no rider's trip grows by more
   than 40% (+0.5 km), and the shared route saves at least 15% of the separate trips.
   Busy area-to-area routes at this hour are listed as places to offer shared seats.
5. **Gemini.** Gemini receives only the retrieved aggregates, the candidate areas, the
   pools and routes, the hour, the vehicle type and the driver's nearest area name. It
   returns the best 3 areas **by id from the candidate list**, one-sentence reasons, a
   summary and a pooling tip, in English or Nepali. An answer naming any other area is
   rejected. Answers are cached for 5 minutes per identical question.
6. **Fallback.** No `GEMINI_API_KEY`, a timeout, a 429 or a bad answer: the rules
   ranking and wording are returned instead (`analysis.by = "rules"`).

Gemini never receives names, phone numbers, exact coordinates, ride ids or chat.

## Rider routines: shared-ride offers

`lib/rider-routines.js`, panel `public/rider-routines.js`, tests `test/rider-routines.test.js`.

1. **Find routines.** From the rider's own trips in the last 56 days, trips with the same
   start and end (within 600 m, or the same named area), on the same kind of day
   (weekday or Saturday), within 45 minutes of each other in time of day form a routine
   once they happen on at least 3 different days. The usual time is the median.
2. **Offer.** From 40 minutes before until 10 minutes after the usual time, unless the
   rider booked in the last hour, the rider sees a card in the app:
   - *A driver is heading that way*: a car or auto trip with a driver whose position is
     within 2.5 km of the rider's pickup and whose drop is within 1.5 km of theirs.
   - *Riders going the same way*: waiting requests from within 1 km of the rider's pickup
     to within 1.5 km of their drop.
   - Otherwise a plain reminder of the usual trip, with the number of drivers nearby.
3. **Book.** "Book shared ride" fills the normal booking form (pickup, destination, an
   auto instead of a bike, and a pickup note saying the rider is happy to share). The
   rider still sees the fare and confirms. Drivers then see matching requests grouped in
   their pooling panel. "Not today" hides it for the day; "Stop usual-ride suggestions"
   turns it off on that device.
4. **Notification.** If the rider turned on ride alerts, the browser also shows a generic
   notification ("A ride for your usual trip is available"), so nothing about the route
   appears on a lock screen. Like the other ride alerts, this works while GoRide is open;
   there is no background push service yet.

Other riders and drivers appear only as counts and area names. A rider with fewer than 3
trips gets a labelled sample routine while sample data is on.

`GET /api/rider/routine-offer` (signed-in passengers, and drivers using the passenger view)
returns `{ demo, note, routines: [...], offer: { kind, message, routine, minutesUntilUsual,
driversHeading, ridersSameWay, nearbyDrivers, booking } | null }`.

Not done yet: the shared seat is not reserved in dispatch. Two riders who both accept the
offer are two bookings that drivers see grouped; joining a rider to a driver's existing
trip, and a shared fare, need a dispatch and pricing change.

## Sample data

GoRide has very few real rides so far. While there are fewer than 40 rides in the last
28 days, two weeks of synthetic Biratnagar trips (shaped by `LOCAL_CONTEXT`) are mixed
in memory, and if nothing is waiting a few sample waiting requests are created so the
pooling view has something to show. Nothing is written to the database. Every response
built this way has `data.demo = true` and the panel shows a "Sample data" label.
Set `GORIDE_HOTSPOT_DEMO=off` to never use sample data, or `on` to always use it.

The local notes are working assumptions for the pilot (hospital mornings, Bus Park at
dawn, campus shifts, Saturday shopping). Edit them as the team learns the city.

## API

`GET /api/driver/hotspots?lat=&lng=&lang=en|ne` (signed-in drivers only). `lat`/`lng`
are optional; without them the driver's last shared location is used. The vehicle comes
from the driver's application.

`GET /api/admin/hotspots?lat=&lng=&vehicle=&lang=` (admins). Same answer, and pools
include `rideIds` so an operator can act on them.

```json
{
  "nepalTime": { "hour": 8, "dayType": "weekday" },
  "vehicle": "Auto / E-rickshaw",
  "data": { "realRides": 28, "demo": true, "demoOpenRequests": true, "note": "..." },
  "hotspots": [{ "zone": { "id": "koshi-hospital", "name": "Koshi Hospital", "ne": "...", "lat": 26.4602, "lng": 87.269 },
                 "expectedRidesNextHour": 5.5, "openNow": 3, "nearbyDrivers": 1, "distanceKm": 0.9, "etaMinutes": 4,
                 "reasons": ["..."], "aiReason": "..." }],
  "pooling": { "available": true, "live": [{ "size": 2, "pickupArea": "...", "dropAreas": ["..."], "savedKm": 2.4, "maxDetourPct": 12 }],
               "corridors": [{ "from": "...", "to": "...", "ridersPerHour": 1.3 }], "tip": "..." },
  "analysis": { "by": "gemini", "model": "gemini-3.6-flash", "summary": "...", "fallbackReason": null },
  "retrieved": [{ "id": "hist:koshi-hospital:weekday:4", "kind": "history", "relevance": 0.98, "text": "..." }]
}
```

## Settings

| Variable | Default | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | unset | Server-side key. Without it the rules answer is used. |
| `GEMINI_MODEL` | `gemini-3.6-flash` | Text model (shared with other features). |
| `DRIVER_RAG_TIMEOUT_MS` | `8000` | Gemini time limit before the rules answer is used. |
| `GORIDE_HOTSPOT_DEMO` | `auto` | `auto`, `on` or `off` for sample data. |

No migration is needed. When ride history grows, the same profiles can be stored in a
`pgvector` table (the extension is already enabled for the place AI) and refreshed on a
schedule instead of being rebuilt per request.
