/* Verify critical database invariants with transaction-scoped test rows. */
const db = require("../db");

async function main() {
  await db.init();
  await db.withClient(async client => {
    await client.query("begin");
    try {
      const suffix = Date.now().toString();
      const firstRide = "CI-INTEGRITY-" + suffix + "-1";
      const secondRide = "CI-INTEGRITY-" + suffix + "-2";
      const driverPhone = "+1555" + suffix.slice(-7);

      await client.query(
        `insert into rides
           (id, passenger_phone, pickup, destination, vehicle, payment, fare, status, driver_phone)
         values ($1, '+15550000002', 'CI pickup', 'CI destination', 'Bike', 'Cash', 100, 'accepted', $2)`,
        [firstRide, driverPhone]
      );

      await client.query("savepoint duplicate_active_ride");
      let duplicateBlocked = false;
      try {
        await client.query(
          `insert into rides
             (id, passenger_phone, pickup, destination, vehicle, payment, fare, status, driver_phone)
           values ($1, '+15550000003', 'CI pickup 2', 'CI destination 2', 'Bike', 'Cash', 100, 'accepted', $2)`,
          [secondRide, driverPhone]
        );
      } catch (error) {
        duplicateBlocked = error.code === "23505";
        await client.query("rollback to savepoint duplicate_active_ride");
      }
      if (!duplicateBlocked) throw new Error("Unique active-driver ride constraint did not reject a duplicate.");

      await client.query("savepoint negative_fare");
      let negativeFareBlocked = false;
      try {
        await client.query("update rides set fare = -1 where id = $1", [firstRide]);
      } catch (error) {
        negativeFareBlocked = error.code === "23514";
        await client.query("rollback to savepoint negative_fare");
      }
      if (!negativeFareBlocked) throw new Error("Non-negative fare constraint did not reject a negative fare.");

      await client.query(
        "insert into ride_declines (ride_id, driver_phone) values ($1, $2)",
        [firstRide, driverPhone]
      );
      await client.query("savepoint duplicate_decline");
      let duplicateDeclineBlocked = false;
      try {
        await client.query(
          "insert into ride_declines (ride_id, driver_phone) values ($1, $2)",
          [firstRide, driverPhone]
        );
      } catch (error) {
        duplicateDeclineBlocked = error.code === "23505";
        await client.query("rollback to savepoint duplicate_decline");
      }
      if (!duplicateDeclineBlocked) throw new Error("Duplicate ride decline was not rejected.");

      const passengerPhone = "+15550000011" + suffix.slice(-3);
      const driverPhoneForRefs = "+15550000022" + suffix.slice(-3);
      const appId = "CI-APP-" + suffix;
      await client.query(
        "insert into users (name, phone, role, password_hash) values ('CI passenger', $1, 'passenger', 'test'), ('CI driver', $2, 'driver', 'test')",
        [passengerPhone, driverPhoneForRefs]
      );
      const users = await client.query(
        "select id, phone from users where phone = any($1::text[])",
        [[passengerPhone, driverPhoneForRefs]]
      );
      const passengerId = users.rows.find(row => row.phone === passengerPhone).id;
      const driverId = users.rows.find(row => row.phone === driverPhoneForRefs).id;

      await client.query(
        `insert into rides
           (id, passenger_phone, pickup, destination, vehicle, payment, fare, status, driver_phone)
         values ('CI-REF-' || $1, $2, 'CI pickup', 'CI destination', 'Bike', 'Cash', 100, 'accepted', $3)`,
        [suffix, passengerPhone, driverPhoneForRefs]
      );
      const linkedRide = await client.query(
        "select passenger_id, driver_id, accepted_at from rides where id = $1",
        ["CI-REF-" + suffix]
      );
      if (linkedRide.rows[0]?.passenger_id !== passengerId || linkedRide.rows[0]?.driver_id !== driverId || !linkedRide.rows[0]?.accepted_at) {
        throw new Error("Ride user references or accepted_at were not populated.");
      }

      await client.query("insert into driver_status (phone, online) values ($1, false)", [driverPhoneForRefs]);
      await client.query(
        "insert into driver_locations (id, name, phone, role, lat, lng) values ($1, 'CI driver', $2, 'driver', 27.7, 85.3)",
        ["driver:" + driverPhoneForRefs, driverPhoneForRefs]
      );
      await client.query(
        "insert into driver_applications (id, phone, name) values ($1, $2, 'CI driver')",
        [appId, driverPhoneForRefs]
      );
      const linkedRows = await client.query(
        `select
           (select user_id from driver_status where phone = $1) as status_user_id,
           (select user_id from driver_locations where phone = $1) as location_user_id,
           (select user_id from driver_applications where phone = $1) as application_user_id`,
        [driverPhoneForRefs]
      );
      const linked = linkedRows.rows[0];
      if (linked.status_user_id !== driverId || linked.location_user_id !== driverId || linked.application_user_id !== driverId) {
        throw new Error("Driver status, location or application user reference was not populated.");
      }

      await client.query(
        "update rides set status = 'arrived', arrived_at = now() where id = $1 and status = 'accepted'",
        ["CI-REF-" + suffix]
      );
      await client.query(
        "update rides set status = 'in_progress', started_at = now() where id = $1 and status = 'arrived'",
        ["CI-REF-" + suffix]
      );
      await client.query(
        "update rides set status = 'completed', commission = 10, driver_earning = 90, completed_at = now() where id = $1 and status = 'in_progress'",
        ["CI-REF-" + suffix]
      );
      const events = await client.query(
        "select status from ride_events where ride_id = $1 order by id",
        ["CI-REF-" + suffix]
      );
      if (events.rows.map(row => row.status).join(",") !== "accepted,arrived,in_progress,completed") {
        throw new Error("Ride status history trigger did not record accept, arrival, start and completion.");
      }
      const lifecycleTimes = await client.query(
        "select arrived_at, started_at, completed_at from rides where id = $1",
        ["CI-REF-" + suffix]
      );
      if (!lifecycleTimes.rows[0]?.arrived_at || !lifecycleTimes.rows[0]?.started_at || !lifecycleTimes.rows[0]?.completed_at) {
        throw new Error("Ride arrival, start or completion timestamp was not persisted.");
      }

      /* ---------- ride lifecycle ordering (migration 016) ---------- */
      const rideRefId = "CI-REF-" + suffix;
      const skipRideId = "CI-SKIP-" + suffix;

      await client.query("savepoint invalid_transition");
      let invalidTransitionBlocked = false;
      try {
        await client.query("update rides set status = 'in_progress' where id = $1", [rideRefId]);
      } catch (error) {
        invalidTransitionBlocked = error.code === "23514";
        await client.query("rollback to savepoint invalid_transition");
      }
      if (!invalidTransitionBlocked) {
        throw new Error("A completed ride was allowed to return to in_progress.");
      }

      await client.query(
        `insert into rides (id, passenger_phone, pickup, destination, vehicle, payment, fare, status)
         values ($1, $2, 'CI pickup', 'CI destination', 'Bike', 'Cash', 100, 'searching')`,
        [skipRideId, passengerPhone]
      );
      await client.query("savepoint skipped_stage");
      let skippedStageBlocked = false;
      try {
        await client.query(
          "update rides set status = 'completed', completed_at = now() where id = $1",
          [skipRideId]
        );
      } catch (error) {
        skippedStageBlocked = error.code === "23514";
        await client.query("rollback to savepoint skipped_stage");
      }
      if (!skippedStageBlocked) {
        throw new Error("A searching ride was allowed to jump straight to completed.");
      }

      await client.query("savepoint start_without_arrival");
      let startWithoutArrivalBlocked = false;
      try {
        await client.query("update rides set started_at = now() where id = $1", [skipRideId]);
      } catch (error) {
        startWithoutArrivalBlocked = error.code === "23514";
        await client.query("rollback to savepoint start_without_arrival");
      }
      if (!startWithoutArrivalBlocked) {
        throw new Error("A trip was allowed to start without an arrival timestamp.");
      }

      // The one-active-ride guard must cover arrived and in_progress, not only accepted.
      const activeRideId = "CI-ACTIVE-" + suffix;
      await client.query(
        `insert into rides (id, passenger_phone, pickup, destination, vehicle, payment, fare, status, driver_phone)
         values ($1, $2, 'CI pickup', 'CI destination', 'Bike', 'Cash', 100, 'accepted', $3)`,
        [activeRideId, "+15550000044" + suffix.slice(-3), driverPhoneForRefs]
      );
      await client.query(
        "update rides set status = 'arrived', arrived_at = now() where id = $1",
        [activeRideId]
      );
      await client.query("savepoint duplicate_active_stage");
      let duplicateActiveStageBlocked = false;
      try {
        await client.query(
          `insert into rides (id, passenger_phone, pickup, destination, vehicle, payment, fare, status, driver_phone)
           values ($1, $2, 'CI pickup', 'CI destination', 'Bike', 'Cash', 100, 'accepted', $3)`,
          ["CI-ACTIVE-2-" + suffix, "+15550000055" + suffix.slice(-3), driverPhoneForRefs]
        );
      } catch (error) {
        duplicateActiveStageBlocked = error.code === "23505";
        await client.query("rollback to savepoint duplicate_active_stage");
      }
      if (!duplicateActiveStageBlocked) {
        throw new Error("A driver was allowed two active rides across lifecycle stages.");
      }

      const eventsAfterRejections = await client.query(
        "select count(*)::int as total from ride_events where ride_id = $1",
        [rideRefId]
      );
      if (eventsAfterRejections.rows[0].total !== 4) {
        throw new Error("Rejected ride updates recorded extra ride events.");
      }
      /* ---------- subscription period (migration 017) ---------- */
      await client.query("savepoint invalid_subscription_period");
      let invalidSubscriptionBlocked = false;
      try {
        await client.query(
          `update driver_applications
              set subscription_started_at = now(), subscription_expires_at = now() - interval '1 day'
            where id = $1`,
          [appId]
        );
      } catch (error) {
        invalidSubscriptionBlocked = error.code === "23514";
        await client.query("rollback to savepoint invalid_subscription_period");
      }
      if (!invalidSubscriptionBlocked) {
        throw new Error("A subscription period ending before it started was accepted.");
      }
      /* ---------- payment ledger (migration 018) ---------- */
      const paymentKey = "ci-payment-" + suffix;
      await client.query(
        `insert into payment_attempts (purpose, provider, amount, idempotency_key)
         values ('subscription', 'manual', 0, $1)`,
        [paymentKey]
      );
      await client.query("savepoint negative_payment");
      let negativePaymentBlocked = false;
      try {
        await client.query(
          `insert into payment_attempts (purpose, provider, amount, idempotency_key)
           values ('subscription', 'manual', -1, $1)`,
          [paymentKey + "-negative"]
        );
      } catch (error) {
        negativePaymentBlocked = error.code === "23514";
        await client.query("rollback to savepoint negative_payment");
      }
      if (!negativePaymentBlocked) throw new Error("A negative payment amount was accepted.");

      await client.query("savepoint duplicate_payment");
      let duplicatePaymentBlocked = false;
      try {
        await client.query(
          `insert into payment_attempts (purpose, provider, amount, idempotency_key)
           values ('subscription', 'manual', 0, $1)`,
          [paymentKey]
        );
      } catch (error) {
        duplicatePaymentBlocked = error.code === "23505";
        await client.query("rollback to savepoint duplicate_payment");
      }
      if (!duplicatePaymentBlocked) throw new Error("A duplicate payment idempotency key was accepted.");
      /* ---------- append-only admin audit log (migration 019) ---------- */
      await client.query(
        `insert into admin_action_log (action, target_table, target_id)
         values ('application.review', 'driver_applications', $1)`,
        [appId]
      );
      for (const statement of [
        "update admin_action_log set action = 'tampered'",
        "delete from admin_action_log"
      ]) {
        await client.query("savepoint immutable_audit_log");
        let auditWriteBlocked = false;
        try {
          await client.query(statement);
        } catch (error) {
          auditWriteBlocked = error.code === "23514";
          await client.query("rollback to savepoint immutable_audit_log");
        }
        if (!auditWriteBlocked) throw new Error(`Admin audit log allowed: ${statement}`);
      }

      const auditRows = await client.query(
        "select count(*)::int as total from admin_action_log where target_id = $1",
        [appId]
      );
      if (auditRows.rows[0].total !== 1) {
        throw new Error("The admin audit log did not keep exactly one append-only entry.");
      }

      // Assistive feature stores: seeded aliases plus severity/score guards.
      const aliases = await client.query("select count(*)::int as count from place_aliases");
      if (aliases.rows[0].count < 1) throw new Error("Place alias seed rows are missing.");

      await client.query(
        "insert into safety_events (ride_id, driver_phone, kind, severity, detail) values ($1, $2, 'overspeed', 'high', '{}'::jsonb)",
        ["CI-REF-" + suffix, driverPhoneForRefs]
      );
      await client.query("savepoint bad_severity");
      let badSeverityBlocked = false;
      try {
        await client.query(
          "insert into safety_events (driver_phone, kind, severity) values ($1, 'overspeed', 'critical')",
          [driverPhoneForRefs]
        );
      } catch (error) {
        badSeverityBlocked = error.code === "23514";
        await client.query("rollback to savepoint bad_severity");
      }
      if (!badSeverityBlocked) throw new Error("Safety event severity constraint did not reject an unknown level.");

      await client.query("savepoint bad_score");
      let badScoreBlocked = false;
      try {
        await client.query(
          `insert into fraud_signals (subject_phone, subject_role, signal, weight, score, level)
           values ($1, 'driver', 'cancel_burst', 25, 120, 'low')`,
          [driverPhoneForRefs]
        );
      } catch (error) {
        badScoreBlocked = error.code === "23514";
        await client.query("rollback to savepoint bad_score");
      }
      if (!badScoreBlocked) throw new Error("Fraud signal score constraint did not reject 120.");

      await client.query("rollback");
      console.log(
        "Database integrity smoke test passed; constraints, ride lifecycle triggers, subscription period guards, " +
          "payment ledger guards, admin audit log guards, assistive feature stores, relational references and ride events verified; all test rows rolled back."
      );
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  });
}

main()
  .catch(error => {
    console.error("Database integrity smoke test failed:", error.message);
    process.exitCode = 1;
  })
  .finally(() => db.close().catch(error => {
    console.error("Database close failed:", error.message);
    process.exitCode = 1;
  }));
