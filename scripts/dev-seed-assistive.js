#!/usr/bin/env node
/*
 * DEV VERIFICATION ONLY — not production code, never deployed.
 *
 * Shapes the rows each assistive panel needs, against a scratch database that
 * has already been migrated with `npm run db:migrate`.
 *
 * Required env:
 *   DEV_SEED_DATABASE_URL  postgres:// URL of the scratch database (loopback only)
 * Optional env:
 *   DEV_SEED_MODE=full|users   full (default) = panels populated;
 *                              users = only sign-in profiles, zero operational rows
 *
 * Refuses to run in production, without DEV_SEED_DATABASE_URL, or against a
 * non-loopback host, and refuses a database where migration 020 has not run.
 *
 * Seeded shape:
 *   admin, one passenger, two drivers (one approved+online+nearby, one with an
 *   active ride and a stale off-route feed), place aliases, a searching ride
 *   with a matchable driver, four completed trips in the last week, and
 *   fraud-shaped cancellations/declines for the second driver.
 */
const { Client } = require("pg");

if (process.env.NODE_ENV === "production") {
  console.error("[dev-seed] refusing to run in production");
  process.exit(1);
}

const URL_VALUE = process.env.DEV_SEED_DATABASE_URL;
if (!URL_VALUE) {
  console.error("[dev-seed] DEV_SEED_DATABASE_URL is required, e.g. DEV_SEED_DATABASE_URL=postgres://postgres:rehearse@127.0.0.1:55432/goride_dev_assistive");
  process.exit(1);
}
let host;
try {
  host = new URL(URL_VALUE).hostname;
} catch {
  console.error("[dev-seed] DEV_SEED_DATABASE_URL is not a valid URL");
  process.exit(1);
}
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(host)) {
  console.error(`[dev-seed] refusing non-loopback database host "${host}"; this script is for scratch databases only`);
  process.exit(1);
}

const MODE = String(process.env.DEV_SEED_MODE || "full").toLowerCase();
if (!["full", "users"].includes(MODE)) {
  console.error("[dev-seed] DEV_SEED_MODE must be full or users");
  process.exit(1);
}

const PASSENGER_PHONE = "+9779800000001";
const DRIVER_PHONE = "+9779800000002";
const DRIVER_B_PHONE = "+9779800000003";
const ADMIN_PHONE = "+9779800000009";

async function main() {
  const client = new Client({ connectionString: URL_VALUE });
  await client.connect();

  const schema = await client.query("select to_regclass('public.place_aliases') as table_name");
  if (!schema.rows[0].table_name) {
    console.error("[dev-seed] place_aliases is missing: run `npm run db:migrate` (DATABASE_URL pointing at this database) first");
    await client.end();
    process.exit(1);
  }

  await client.query(
    `insert into users (name, phone, role, password_hash, neon_auth_user_id, email)
     values ('Zubin Admin', $1, 'admin', 'dev-seed', null, null),
            ('Asha Passenger', $2, 'passenger', 'dev-seed', 'dev-passenger-0001', 'passenger@goride.test'),
            ('Bikash Driver', $3, 'driver', 'dev-seed', 'dev-driver-0001', 'driver@goride.test'),
            ('Sita Rana', $4, 'driver', 'dev-seed', 'dev-driver-0002', 'driver2@goride.test')
     on conflict (phone, role) do nothing`,
    [ADMIN_PHONE, PASSENGER_PHONE, DRIVER_PHONE, DRIVER_B_PHONE]
  );

  if (MODE === "users") {
    const counts = await client.query(
      `select (select count(*)::int from users) users,
              (select count(*)::int from rides) rides,
              (select count(*)::int from safety_events) safety_events`
    );
    console.log("[dev-seed] users-only shape:", counts.rows[0]);
    await client.end();
    return;
  }

  // Pickup-point aliases: the migration seeds the base set; add one extra landmark.
  await client.query(
    `insert into place_aliases (alias, place_name, area, lat, lng, kind)
     values ('campus gate', 'Birat Medical College', 'Biratnagar', 26.52338, 87.27892, 'landmark')
     on conflict (alias) do nothing`
  );

  await client.query(
    `insert into driver_applications (id, phone, name, license, vehicle, vehicle_number, vehicle_model, vehicle_color, status, subscription_plan, admin_note)
     values ('DEV-APP-A', $1, 'Bikash Driver', '01-02-03456789', 'Bike', 'BA 1 PA 1234', 'Honda Shine', 'Black', 'approved', 'bike_weekly', 'Dev verification seed.'),
            ('DEV-APP-B', $2, 'Sita Rana', '01-02-09999999', 'Bike', 'BA 2 PA 5678', 'Bajaj Pulsar', 'Blue', 'approved', 'bike_weekly', 'Dev verification seed.')
     on conflict (id) do nothing`,
    [DRIVER_PHONE, DRIVER_B_PHONE]
  );

  // Driver A: approved, online and near the airport pickup.
  // Driver B: online but on an active ride, with a stale, off-route location feed.
  await client.query(
    `insert into driver_status (phone, online) values ($1, true), ($2, true)
     on conflict (phone) do update set online = true`,
    [DRIVER_PHONE, DRIVER_B_PHONE]
  );
  await client.query(
    `insert into driver_locations (id, name, phone, role, lat, lng, updated_at)
     values ('DEV-LOC-A', 'Bikash Driver', $1, 'driver', 26.4532, 87.2726, now()),
            ('DEV-LOC-B', 'Sita Rana', $2, 'driver', 26.4550, 87.2740, now() - interval '12 minutes')
     on conflict (id) do update
       set phone = excluded.phone, name = excluded.name, role = excluded.role,
           lat = excluded.lat, lng = excluded.lng, updated_at = excluded.updated_at`,
    [DRIVER_PHONE, DRIVER_B_PHONE]
  );

  // Demand history + earnings coach: four completed trips inside the last week.
  const completed = [
    ["DEV-RIDE-EARN-1", 150, 135, 15, "Biratnagar, Traffic Chowk", "Itahari", 1],
    ["DEV-RIDE-EARN-2", 160, 144, 16, "Biratnagar, Traffic Chowk", "Dharan", 2],
    ["DEV-RIDE-EARN-3", 120, 108, 12, "Biratnagar Airport", "Biratnagar, Traffic Chowk", 3],
    ["DEV-RIDE-EARN-4", 210, 189, 21, "Itahari", "Biratnagar Airport", 5]
  ];
  for (const [id, fare, earning, commission, pickup, destination, daysAgo] of completed) {
    await client.query(
      `insert into rides (id, passenger_phone, pickup, destination, vehicle, payment, fare, status, driver_phone,
                          commission, driver_earning, created_at, accepted_at, arrived_at, started_at, completed_at)
       values ($1, $2, $3, $4, 'Bike', 'Cash', $5, 'completed', $6, $7, $8,
               now() - ($9 || ' days')::interval,
               now() - ($9 || ' days')::interval + interval '2 minutes',
               now() - ($9 || ' days')::interval + interval '5 minutes',
               now() - ($9 || ' days')::interval + interval '6 minutes',
               now() - ($9 || ' days')::interval + interval '28 minutes')
       on conflict (id) do nothing`,
      [id, PASSENGER_PHONE, pickup, destination, fare, DRIVER_PHONE, commission, earning, String(daysAgo)]
    );
  }

  // Driver matching: one searching ride from the airport, driver A is eligible.
  await client.query(
    `insert into rides (id, passenger_phone, pickup, destination, vehicle, payment, fare, status, requested_female_driver)
     values ('DEV-RIDE-MATCH', $1, 'Biratnagar Airport', 'Itahari', 'Bike', 'Cash', 150, 'searching', false)
     on conflict (id) do nothing`,
    [PASSENGER_PHONE]
  );

  // Safety monitoring: an in-progress ride whose driver has a stale, off-route feed.
  await client.query(
    `insert into rides (id, passenger_phone, pickup, destination, vehicle, payment, fare, status, driver_phone,
                        accepted_at, arrived_at, started_at)
     values ('DEV-RIDE-SAFETY', $1, 'Biratnagar Airport', 'Itahari', 'Bike', 'Cash', 150, 'in_progress', $2,
             now() - interval '25 minutes', now() - interval '22 minutes', now() - interval '20 minutes')
     on conflict (id) do nothing`,
    [PASSENGER_PHONE, DRIVER_B_PHONE]
  );

  // Fraud detection: cancellation burst plus a decline rate above 60%.
  for (let index = 0; index < 4; index += 1) {
    await client.query(
      `insert into rides (id, passenger_phone, pickup, destination, vehicle, payment, fare, status, driver_phone, created_at)
       values ('DEV-RIDE-FRAUD-' || $1, $2, 'Biratnagar', 'Itahari', 'Bike', 'Cash', 140, 'cancelled', $3, now() - interval '3 hours')
       on conflict (id) do nothing`,
      [String(index), PASSENGER_PHONE, DRIVER_B_PHONE]
    );
    await client.query(
      `insert into ride_declines (ride_id, driver_phone) values ('DEV-RIDE-FRAUD-' || $1, $2)
       on conflict do nothing`,
      [String(index), DRIVER_B_PHONE]
    );
  }

  const counts = await client.query(
    `select (select count(*)::int from users) users,
            (select count(*)::int from rides) rides,
            (select count(*)::int from driver_applications) applications,
            (select count(*)::int from driver_locations) locations,
            (select count(*)::int from ride_declines) declines,
            (select count(*)::int from place_aliases) aliases`
  );
  console.log("[dev-seed] full shape:", counts.rows[0]);
  await client.end();
}

main().catch(error => {
  console.error("[dev-seed] failed:", error.message);
  process.exit(1);
});
