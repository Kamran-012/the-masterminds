/* Idempotent demo data for the GoRide UI: run with `npm run db:seed`.
 * Every row uses a fixed id and `on conflict do nothing`, so re-running is safe.
 */
const db = require("./index");
const { hashPassword } = require("../lib/passwords");

// Demo driver password comes from the environment so no working password lives
// in git; the fallback keeps `npm run db:seed` working with no .env additions.
const DEMO_PASSWORD = process.env.DEMO_DRIVER_PASSWORD || "demo1234";

function assertDemoSeedAllowed() {
  if (String(process.env.NODE_ENV || "").toLowerCase() === "production") {
    throw new Error("Refusing to seed demo data when NODE_ENV=production.");
  }
  if (String(process.env.ALLOW_DEMO_SEED || "").toLowerCase() !== "true") {
    throw new Error("Demo seeding is disabled. Set ALLOW_DEMO_SEED=true only on a disposable development database.");
  }
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required before demo seeding.");
  }
}



const APPLICATIONS = [
  {
    id: "A-DEMO-001",
    name: "Bimala Shrestha",
    phone: "9810000001",
    license: "BA-01-2019-00123",
    vehicle: "Bike",
    vehicleNumber: "BA 12 PA 1234",
    vehicleModel: "Honda Dio",
    vehicleColor: "Blue",
    status: "pending",
    note: ""
  },
  {
    id: "A-DEMO-002",
    name: "Ramesh Tamang",
    phone: "9810000002",
    license: "BA-02-2018-00456",
    vehicle: "Auto / E-rickshaw",
    vehicleNumber: "BA 10 PA 5678",
    vehicleModel: "Bajaj RE",
    vehicleColor: "Green",
    status: "under_review",
    note: "Application opened for admin review."
  },
  {
    id: "A-DEMO-003",
    name: "Sita Gurung",
    phone: "9810000003",
    license: "BA-03-2020-00789",
    vehicle: "Bike",
    vehicleNumber: "BA 14 PA 9012",
    vehicleModel: "TVS Jupiter",
    vehicleColor: "White",
    status: "action_required",
    note: "Licence photo is unreadable. Please resubmit."
  },
  {
    id: "A-DEMO-004",
    name: "Anil Karki",
    phone: "9810000004",
    license: "BA-04-2017-00321",
    vehicle: "Car",
    vehicleNumber: "BA 05 PA 3456",
    vehicleModel: "Suzuki Alto",
    vehicleColor: "Silver",
    status: "approved",
    note: "Application approved by admin."
  },
  {
    id: "A-DEMO-005",
    name: "Puja Magar",
    phone: "9810000005",
    license: "BA-05-2016-00654",
    vehicle: "Bike",
    vehicleNumber: "BA 16 PA 7890",
    vehicleModel: "Yamaha Ray",
    vehicleColor: "Red",
    status: "rejected",
    note: "Licence expired in 2024."
  },
  {
    id: "A-DEMO-006",
    name: "Kiran Lama",
    phone: "9810000006",
    license: "BA-06-2015-00987",
    vehicle: "Car",
    vehicleNumber: "BA 07 PA 2345",
    vehicleModel: "Hyundai Santro",
    vehicleColor: "Grey",
    status: "suspended",
    note: "Suspended after a rider complaint."
  }
];

const RIDES = [
  {
    id: "R-DEMO-001",
    pickup: "Patan Durbar Square",
    destination: "Boudhanath Stupa",
    vehicle: "Bike",
    payment: "Cash",
    fare: 110,
    status: "searching"
  },
  {
    id: "R-DEMO-002",
    pickup: "Thamel",
    destination: "Kalanki",
    vehicle: "Auto / E-rickshaw",
    payment: "eSewa",
    fare: 140,
    status: "searching"
  },
  {
    id: "R-DEMO-003",
    pickup: "Lazimpat",
    destination: "Baneshwor",
    vehicle: "Car",
    payment: "Cash",
    fare: 300,
    status: "accepted",
    driverPhone: "9810000004"
  },
  {
    id: "R-DEMO-004",
    pickup: "Chabahil",
    destination: "Ratna Park",
    vehicle: "Bike",
    payment: "Khalti",
    fare: 110,
    status: "completed",
    driverPhone: "9810000004",
    commission: 11,
    driverEarning: 99
  },
  {
    id: "R-DEMO-005",
    pickup: "Kalimati",
    destination: "Pulchowk",
    vehicle: "Auto / E-rickshaw",
    payment: "Cash",
    fare: 140,
    status: "cancelled"
  },
  {
    id: "R-DEMO-006",
    pickup: "Budhanilkantha",
    destination: "Chabahil",
    vehicle: "Bike",
    payment: "Cash",
    fare: 110,
    status: "declined"
  }
];

async function seed() {
  assertDemoSeedAllowed();
  const approvals = APPLICATIONS.filter(app => app.status === "approved");
  const passwordHash = hashPassword(DEMO_PASSWORD);

  const counts = await db.withClient(async client => {
    await client.query("begin");
    try {
      for (const app of APPLICATIONS) {
        await client.query(
          `insert into driver_applications
             (id, phone, name, license, vehicle, vehicle_number, vehicle_model, vehicle_color, status, admin_note)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           on conflict (id) do nothing`,
          [
            app.id,
            app.phone,
            app.name,
            app.license,
            app.vehicle,
            app.vehicleNumber,
            app.vehicleModel,
            app.vehicleColor,
            app.status,
            app.note
          ]
        );

        if (app.note) {
          await client.query(
            `insert into application_events (application_id, status, note, actor)
             select $1, $2, $3, 'Admin'
              where not exists (
                select 1 from application_events where application_id = $1 and status = $2 and note = $3
              )`,
            [app.id, app.status, app.note]
          );
        }
      }

      // Approved drivers need a login row so the driver view can be demonstrated.
      for (const app of approvals) {
        await client.query(
          `insert into users (name, phone, role, password_hash)
           values ($1, $2, 'driver', $3)
           on conflict (phone, role) do nothing`,
          [app.name, app.phone, passwordHash]
        );
        await client.query(
          `insert into driver_status (phone, online, updated_at)
           values ($1, false, now())
           on conflict (phone) do nothing`,
          [app.phone]
        );
      }

      for (const ride of RIDES) {
        await client.query(
          `insert into rides
             (id, passenger_phone, pickup, destination, vehicle, payment, fare, status,
              driver_phone, commission, driver_earning, completed_at)
           values ($1, '9800000001', $2, $3, $4, $5, $6, $7, $8, $9, $10,
                   case when $7 = 'completed' then now() else null end)
           on conflict (id) do nothing`,
          [
            ride.id,
            ride.pickup,
            ride.destination,
            ride.vehicle,
            ride.payment,
            ride.fare,
            ride.status,
            ride.driverPhone || null,
            ride.commission ?? null,
            ride.driverEarning ?? null
          ]
        );
      }

      const summary = await client.query(
        `select
           (select count(*)::int from driver_applications where id like 'A-DEMO-%') as applications,
           (select count(*)::int from rides where id like 'R-DEMO-%') as rides,
           (select count(*)::int from users where phone like '98100000%') as demo_drivers`
      );
      await client.query("commit");
      return summary.rows[0];
    } catch (err) {
      await client.query("rollback");
      throw err;
    }
  });

  return counts;
}

async function main() {
  await db.init();
  const counts = await seed();
  console.log("Demo data ready:", counts);
  console.log(
    `Approved demo driver login: ${APPLICATIONS.find(a => a.status === "approved").phone} / ${DEMO_PASSWORD}`
  );
}

if (require.main === module) {
  main()
    .catch(err => {
      console.error("Seeding failed:", err.message);
      process.exitCode = 1;
    })
    .finally(() => db.close());
}

module.exports = { seed };
