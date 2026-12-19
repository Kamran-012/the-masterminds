/**
 * A ride that no driver accepts in time cancels itself.
 *
 * Runs without a paid cron: the server calls expireStaleRides() when anyone polls /api/state
 * (riders, drivers and the admin page all do) and right before every new booking, so an old,
 * unanswered ride never blocks the same number from booking again.
 *
 * RIDE_SEARCH_MINUTES sets how long a ride may look for a driver (default 5, 1 to 120).
 */
const DEFAULT_MINUTES = 5;
const POLL_GAP_MS = 15000;

const SMS = {
  noDriver: minutes => "GoRide: Maaf garnus, " + minutes + " minet samma kunai driver le tapai ko ride swikar garena, tesaile ride radda bhayo. Kripaya pheri book garnus. Dhanyabad."
};

function searchMinutes(env = process.env) {
  const n = Math.floor(Number(env.RIDE_SEARCH_MINUTES));
  if (!Number.isFinite(n) || n < 1) return DEFAULT_MINUTES;
  return Math.min(n, 120);
}

const NOTE = minutes => "No driver accepted within " + minutes + " minutes, so GoRide cancelled this ride.";

// One statement: rides still searching past the limit become cancelled, with a note in the ride chat,
// and their open driver offers are withdrawn. A driver accepting at the same moment is safe: acceptance
// also requires status = 'searching', and Postgres lets only one of the two updates win the row.
const EXPIRE_SQL = `
  with stale as (
    update rides
       set status = 'cancelled', updated_at = now(),
           chat = coalesce(chat, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
             'sender', 'GoRide', 'kind', 'cancellation', 'text', $2::text, 'at', now()))
     where status = 'searching' and created_at < now() - ($1::int * interval '1 minute')
     returning id, passenger_phone, booking_source, pickup, destination
  ), offers as (
    update ride_offers o set status = 'cancelled', responded_at = now()
      from stale where o.ride_id = stale.id and o.status = 'offered'
     returning o.ride_id
  )
  select id, passenger_phone, booking_source, pickup, destination, (select count(*)::int from offers) as offers_withdrawn
    from stale`;

let lastRun = 0;
let running = null;

/**
 * Cancel every ride that has searched longer than the limit. Text phone-booked riders (they have no app to
 * see it) and send the admin one note. Never throws: a failure here must not break a poll or a booking.
 *
 * deps: { db, sendSms, alertAdmin(text, key), env, log, now }
 * opts.force skips the 15-second gap between poll-triggered runs (bookings always force).
 */
async function expireStaleRides(deps, { force = false } = {}) {
  const now = (deps.now || Date.now)();
  if (!force && now - lastRun < POLL_GAP_MS) return { skipped: true, expired: [] };
  if (running) return running;
  lastRun = now;
  const log = deps.log || ((...args) => console.warn(...args));
  running = (async () => {
    const minutes = searchMinutes(deps.env);
    let rows;
    try {
      rows = (await deps.db.query(EXPIRE_SQL, [minutes, NOTE(minutes)])).rows;
    } catch (error) {
      log("[ride-expiry] could not expire rides:", error.code || error.name);
      return { expired: [] };
    }
    if (!rows.length) return { expired: [] };
    log("[ride-expiry] cancelled, no driver accepted:", rows.map(r => r.id).join(", "));
    const jobs = rows
      .filter(r => r.booking_source === "phone" && r.passenger_phone)
      .map(r => Promise.resolve()
        .then(() => deps.sendSms({ to: r.passenger_phone, text: SMS.noDriver(minutes), idempotencyKey: "ride-expired:" + r.id }))
        .catch(error => log("[ride-expiry] rider SMS not sent:", r.id, error.code || "SMS_ERROR")));
    const list = rows.map(r => r.id + " (" + r.pickup + " to " + r.destination + (r.booking_source === "phone" ? ", phone booking" : "") + ")");
    jobs.push(Promise.resolve()
      .then(() => deps.alertAdmin(
        "GoRide: " + rows.length + " ride" + (rows.length === 1 ? "" : "s") + " cancelled because no driver accepted within " +
        minutes + " minutes: " + list.join("; ") + ".", "ride-expired:" + rows.map(r => r.id).join(",")))
      .catch(error => log("[ride-expiry] admin note not sent:", error.code || "ALERT_ERROR")));
    await Promise.all(jobs);
    return { expired: rows.map(r => r.id) };
  })();
  try { return await running; } finally { running = null; }
}

function resetForTests() { lastRun = 0; running = null; }

module.exports = { expireStaleRides, searchMinutes, SMS, NOTE, EXPIRE_SQL, DEFAULT_MINUTES, resetForTests };
