/* GoRide server: static frontend + Postgres-backed JSON API. */
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// Load local Neon CLI output before the legacy .env file; shell-injected
// variables always take precedence. Keep .env.local and .env out of Git.
for (const file of [".env.local", ".env"]) {
  if (fs.existsSync(path.join(__dirname, file))) process.loadEnvFile(path.join(__dirname, file));
}
const { handleAuthRoute, getNeonAuthSession, profileEmailOtp } = require("./lib/neon-auth");
const { createAccountLinkingService } = require("./lib/account-linking");
const adminAccess = require("./lib/admin-access");
const { adminAuthUserIds } = adminAccess;
const { isTrustedWrite, retryAfter, overLimit, clientAddress } = require("./lib/request-policy");
const { subscriptionState } = require("./lib/subscriptions");
const sharedRides = require("./lib/shared-rides");
const roadEta = require("./lib/road-eta");
const driverPass = require("./public/driver-pass");
const { migrationState } = require("./lib/db-health");
const places = require("./lib/places");
const placeAi = require("./lib/place-ai");
const placeRag = require("./lib/place-rag");
const smsBooking = require("./lib/sms-booking");
const smsGate = require("./lib/sms-gate");
const eta = require("./lib/eta");
const matching = require("./lib/matching");
const demand = require("./lib/demand");
const driverRag = require("./lib/driver-rag");
const riderRoutines = require("./lib/rider-routines");
const safetyMonitor = require("./lib/safety");
const fraud = require("./lib/fraud");
const earningsCoach = require("./lib/earnings");
const documents = require("./lib/document-checker");
const bookingAssistant = require("./lib/booking-assistant");
const supportRag = require("./lib/support-rag");
const localLlm = require("./lib/local-llm");
const localOcr = require("./lib/local-ocr");
const profile = require("./lib/profile");
const sms = require("./lib/sms");
const driverSmsMode = require("./lib/driver-sms-mode");
const voiceAgent = require("./lib/voice-agent");
const callAgent = require("./lib/call-agent");
const callStt = require("./lib/call-stt");
const callLive = require("./lib/call-live");
const phoneLine = require("./lib/phone-line");
const bookingAlerts = require("./lib/booking-alerts");
const rideExpiry = require("./lib/ride-expiry");
const callVocabulary = require("./lib/call-vocabulary");
const callRecording = require("./lib/call-recording");
const geminiModels = require("./lib/gemini-models");

const PORT = Number(process.env.APP_PORT || process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const root = path.join(__dirname, "public");
const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".apk": "application/vnd.android.package-archive"
};

const pricing = require("./public/ride-pricing");
const trips = require("./lib/trip-options");
const APPLICATION_STATUSES = ["pending", "under_review", "action_required", "approved", "rejected", "suspended"];
const REVIEW_STATUSES = ["under_review", "approved", "rejected", "action_required", "suspended"];
const REASON_REQUIRED = ["action_required", "rejected", "suspended"];
const QR_IMAGE_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/i;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/* ------------------------------- helpers ------------------------------- */

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "geolocation=(self), camera=(), microphone=(self), payment=()",
  "Cross-Origin-Opener-Policy": "same-origin"
};
if (process.env.NODE_ENV === "production") {
  SECURITY_HEADERS["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...SECURITY_HEADERS
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", chunk => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        reject(new HttpError(413, "Request body is too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        resolve(parsed && typeof parsed === "object" ? parsed : {});
      } catch {
        reject(new HttpError(400, "Invalid JSON body."));
      }
    });
    req.on("error", reject);
  });
}

const clean = (value, max = 200) => String(value ?? "").trim().slice(0, max);

function newId(prefix) {
  return prefix + Date.now() + crypto.randomBytes(2).toString("hex").toUpperCase();
}

async function recordAdminAction(runner, {
  actorUserId = null,
  actorLabel = "Admin",
  action,
  targetTable = null,
  targetId = null,
  before = null,
  after = null
}) {
  // Both routes supply the authenticated GoRide profile ID.
  await runner.query(
    `insert into admin_action_log
       (actor_user_id, actor_label, action, target_table, target_id, before_state, after_state)
     values (
       $1,
       $2, $3, $4, $5, $6::jsonb, $7::jsonb
     )`,
    [
      actorUserId,
      actorLabel,
      action,
      targetTable,
      targetId,
      before ? JSON.stringify(before) : null,
      after ? JSON.stringify(after) : null
    ]
  );
}

function mapApplication(row) {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    license: row.license || "",
    vehicle: row.vehicle,
    vehicleNumber: row.vehicle_number || "",
    vehicleModel: row.vehicle_model || "",
    vehicleColor: row.vehicle_color || "",
    qrImage: row.qr_image || "",
    subscriptionPlan: row.subscription_plan || "demo_free",
    subscription: subscriptionState(row),
    status: row.status,
    adminNote: row.admin_note || "",
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    history: []
  };
}

function mapRide(row, viewer = {}) {
  const isAdmin = viewer.role === "admin";
  // The passenger is whoever booked the ride, whatever their account role.
  const isPassenger = Boolean(viewer.phone) && row.passenger_phone === viewer.phone;
  const isAssignedDriver = viewer.role === "driver" && row.driver_phone === viewer.phone;
  return {
    id: row.id,
    pickup: row.pickup,
    destination: row.destination,
    vehicle: row.vehicle,
    payment: row.payment,
    fare: row.fare,
    status: row.status,
    acceptedAt: row.accepted_at ? row.accepted_at.toISOString() : null,
    arrivedAt: row.arrived_at ? row.arrived_at.toISOString() : null,
    startedAt: row.started_at ? row.started_at.toISOString() : null,
    updatedAt: row.updated_at ? row.updated_at.toISOString() : row.created_at.toISOString(),
    requestedFemaleDriver: Boolean(row.requested_female_driver),
    ...trips.privateDetails(row, isPassenger, isAssignedDriver),
    hasLiveOffer: isPassenger && row.status === "searching" && row.has_live_offer === true,
    pickupCoords: row.pickup_lat != null && row.pickup_lng != null ? { lat: Number(row.pickup_lat), lng: Number(row.pickup_lng) } : null,
    destinationCoords: row.destination_lat != null && row.destination_lng != null ? { lat: Number(row.destination_lat), lng: Number(row.destination_lng) } : null,
    // Offered drivers only see the trip details. Never expose sender phone
    // numbers from older chat rows to another participant.
    chat: (isPassenger || isAssignedDriver || isAdmin) && Array.isArray(row.chat)
      ? row.chat.map(({ sender, text, at, kind }) => ({ sender, text, at, kind })) : [],
    rating: row.rating == null ? null : Number(row.rating),
    // Keep contact numbers private; a driver only receives their own assignment number.
    passengerPhone: isAdmin || isPassenger || (isAssignedDriver && row.booking_source === "phone") ? row.passenger_phone || "" : "",
    bookingSource: row.booking_source || "app",
    passengerName: isAdmin || isAssignedDriver ? row.voice_passenger_name || row.passenger_name || "" : "",
    driverPhone: isAdmin || isAssignedDriver ? row.driver_phone || "" : "",
    driverName: isAdmin || isPassenger ? row.driver_name || "" : "",
    commission: row.commission,
    driverEarning: row.driver_earning,
    // Shared ride: the rider asked to share; joined means this rider rides along on another booking,
    // shareRiders counts riders who joined this one. soloFare is what the rider pays if nobody shares.
    shareRide: Boolean(row.share_ride),
    womenOnly: Boolean(row.women_only),
    sharedJoined: Boolean(row.share_lead),
    shareRiders: Number(row.share_riders || 0),
    soloFare: row.solo_fare == null ? null : Number(row.solo_fare),
    createdAt: row.created_at.toISOString(),
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
    // Only the offered driver's own state query selects this: when their offer runs out.
    offerExpiresAt: row.offer_expires_at ? row.offer_expires_at.toISOString() : null
  };
}

async function loadApplications(whereSql = "", params = []) {
  const apps = await db.query(
    `select * from driver_applications ${whereSql} order by updated_at desc limit 200`,
    params
  );
  if (!apps.rowCount) return [];

  const ids = apps.rows.map(row => row.id);
  const events = await db.query(
    `select application_id, status, note, actor, created_at
       from application_events
      where application_id = any($1::text[])
      order by created_at desc, id desc`,
    [ids]
  );

  const history = new Map();
  for (const event of events.rows) {
    const list = history.get(event.application_id) || [];
    list.push({
      status: event.status,
      note: event.note,
      by: event.actor,
      at: event.created_at.toISOString()
    });
    history.set(event.application_id, list);
  }

  return apps.rows.map(row => ({ ...mapApplication(row), history: history.get(row.id) || [] }));
}

async function approvedDriver(phone) {
  const result = await db.query(
    "select status from driver_applications where phone = $1",
    [phone]
  );
  return result.rows[0]?.status === "approved";
}

/** The driver's pass: only a bought, unexpired pass lets them go online and get offers. */
async function driverPassState(phone) {
  const result = await db.query(
    "select vehicle, subscription_plan, subscription_status, subscription_expires_at from driver_applications where phone = $1",
    [phone]
  );
  return driverPass.passState(result.rows[0]);
}

async function driverOnline(phone) {
  const result = await db.query("select online from driver_status where phone = $1", [phone]);
  return Boolean(result.rows[0]?.online);
}

/** The driver's SMS mode setting; off with no number when nothing is saved. */
async function driverSmsSetting(phone) {
  const result = await db.query("select sms_mode, sms_phone from driver_status where phone = $1", [phone]);
  return { smsMode: Boolean(result.rows[0]?.sms_mode), smsPhone: result.rows[0]?.sms_phone || null };
}

async function setDriverOffline(phone) {
  const withdrawn = await db.withClient(async client => {
    await client.query("begin");
    try {
      await client.query(
        `insert into driver_status (phone, online, updated_at) values ($1, false, now())
         on conflict (phone) do update set online = false, updated_at = now()`, [phone]
      );
      await client.query("delete from driver_locations where phone = $1 and role = 'driver'", [phone]);
      const result = await client.query(
        `update ride_offers set status = 'cancelled', responded_at = now()
          where driver_phone = $1 and status = 'offered' and expires_at > now() returning ride_id`, [phone]
      );
      await client.query("commit");
      return result.rows;
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  });
  for (const row of withdrawn) await tryDispatch(row.ride_id, true);
}

function readDriverFields(body, { allowMissingQr = false } = {}) {
  const source = body.driver && typeof body.driver === "object" ? body.driver : body;
  const GENDERS = ["male", "female", "other", "prefer_not_to_say"];
  const gender = GENDERS.includes(String(source.gender || "").trim()) ? String(source.gender).trim() : null;
  const fields = {
    license: clean(source.license, 40),
    vehicleNumber: clean(source.vehicleNumber, 30),
    vehicle: clean(source.vehicle, 30) || "Bike",
    vehicleModel: clean(source.vehicleModel, 60),
    vehicleColor: clean(source.vehicleColor, 30),
    subscriptionPlan: clean(source.subscriptionPlan, 20) || "demo_free",
    gender,
    qrImage: String(source.qrImage || "")
  };

  if (!fields.license || !fields.vehicleNumber || !fields.vehicleModel || !fields.vehicleColor) {
    throw new HttpError(400, "Complete all required driver and vehicle fields.");
  }
  // Documents must match the Nepali formats; store them in one canonical form.
  if (!documents.LICENCE_RE.test(fields.license.replace(/\s+/g, " "))) {
    throw new HttpError(400, "Driving licence number format looks wrong. Use digits in groups, for example 01-02-03456789.");
  }
  if (!documents.PLATE_RE.test(fields.vehicleNumber.replace(/\s+/g, " "))) {
    throw new HttpError(400, "Number plate format looks wrong. Use the zone, lot, class and number, for example KO 1 PA 1234.");
  }
  fields.license = documents.normalizeLicence(fields.license);
  fields.vehicleNumber = documents.normalizePlate(fields.vehicleNumber);
  // The plan chosen here is the pass the driver means to buy; it is bought from the driver screen.
  // "demo_free" is still accepted from older app versions.
  if (!driverPass.catalog[fields.vehicle] ||
      (fields.subscriptionPlan !== "demo_free" && !driverPass.findPlan(fields.vehicle, fields.subscriptionPlan))) {
    throw new HttpError(400, "Choose a valid pass for the selected vehicle.");
  }

  if (fields.qrImage) {
    if (!QR_IMAGE_RE.test(fields.qrImage)) {
      throw new HttpError(400, "Upload a PNG, JPG or WEBP QR image.");
    }
    if (fields.qrImage.length > 1_400_000) {
      throw new HttpError(400, "QR image must be smaller than 1 MB.");
    }
  } else if (!allowMissingQr) {
    throw new HttpError(400, "Please upload a payment QR image.");
  }
  return fields;
}

/* -------------------------------- routes -------------------------------- */

const routes = [];
const route = (method, pattern, handler) => routes.push({ method, pattern, handler });

function matchRoute(method, pathname) {
  const actual = pathname.split("/");
  for (const entry of routes) {
    if (entry.method !== method) continue;
    const parts = entry.pattern.split("/");
    if (parts.length !== actual.length) continue;
    const params = {};
    let matched = true;
    for (let i = 0; i < parts.length; i += 1) {
      if (parts[i].startsWith(":")) params[parts[i].slice(1)] = decodeURIComponent(actual[i]);
      else if (parts[i] !== actual[i]) {
        matched = false;
        break;
      }
    }
    if (matched) return { handler: entry.handler, params };
  }
  return null;
}

async function currentUser(authSession) {
  const authUser = authSession?.user;
  const authUserId = authUser?.id;
  if (!authUserId) return null;

  // Only copy an email from Neon Auth after Better Auth marks it verified.
  // The unique lower-case email index prevents two GoRide profiles from
  // claiming the same verified address. If another profile owns it, keep
  // the existing profile email and let the authenticated request continue.
  const email = clean(authUser.email, 320).toLowerCase();
  if (authUser.emailVerified === true && email) {
    const synced = await db.query(
      `with updated as (
         update users u
            set email = $2
          where u.neon_auth_user_id = $1
            and u.email is distinct from $2
            and not exists (
              select 1 from users other
               where other.id <> u.id and lower(other.email) = $2
            )
          returning u.id, u.name, u.phone, u.role
       )
       select * from updated
       union all
       select u.id, u.name, u.phone, u.role
         from users u
        where u.neon_auth_user_id = $1
          and not exists (select 1 from updated)
       limit 1`,
      [authUserId, email]
    );
    return synced.rows[0] || null;
  }

  const result = await db.query(
    `select u.id, u.name, u.phone, u.role
       from users u
      where u.neon_auth_user_id = $1
      limit 1`,
    [authUserId]
  );
  return result.rows[0] || null;
}

let realtimeServerPromise;

async function getRealtimeServer() {
  if (!process.env.NEON_REALTIME_SECRET) {
    throw new HttpError(503, "Neon Realtime is not configured on this server.");
  }
  if (!realtimeServerPromise) {
    realtimeServerPromise = import("@neon/realtime/server").then(({ createRealtime }) => {
      const databaseUrl = new URL(process.env.DATABASE_URL);
      const databaseName = decodeURIComponent(databaseUrl.pathname.replace(/^\//, "")) || "neondb";
      return createRealtime({
        secret: process.env.NEON_REALTIME_SECRET,
        db: databaseName
      });
    }).catch(error => {
      realtimeServerPromise = null;
      throw error;
    });
  }
  return realtimeServerPromise;
}

route("GET", "/api/realtime/config", async () => {
  const url = clean(process.env.NEON_REALTIME_URL, 2048);
  if (!url) throw new HttpError(503, "Neon Realtime URL is not configured on this server.");
  return { url };
});

route("GET", "/api/realtime/demo/sealed", async () => {
  const { rawSql } = await import("@neon/realtime/server");
  const realtime = await getRealtimeServer();
  const query = rawSql(
    `select id, message, created_at
       from goride_realtime_demo_events
      where topic = $1
      order by id desc
      limit 25`,
    ["goride-demo"]
  );
  return realtime.seal({ query });
});

route("POST", "/api/realtime/demo/events", async ({ user, body }) => {
  if (user.role !== "admin") throw new HttpError(403, "Only an admin can create a Realtime test event.");
  const message = clean(body.message, 180);
  if (!message) throw new HttpError(400, "Enter a short test message.");
  const result = await db.query(
    `insert into goride_realtime_demo_events (topic, message)
     values ('goride-demo', $1)
     returning id, pg_current_xact_id()::text as txid`,
    [message]
  );
  return { id: result.rows[0].id, txid: result.rows[0].txid };
});

route("POST", "/api/admin/login", async ({ authSession, res, body }) => {
  const { user, cookie } = await adminAccess.login(db, accountLinking, authSession, body);
  res.setHeader("Set-Cookie", cookie);
  return { user: { name: user.name, phone: user.phone, role: user.role } };
});

route("POST", "/api/admin/logout", async ({ req, res }) => {
  await adminAccess.revoke(db, req);
  res.setHeader("Set-Cookie", adminAccess.adminCookie(null));
  return { ok: true };
});

route("GET", "/api/health", async () => {
  const result = await db.query("select now() as at");
  const migrations = await migrationState(db.query);
  return {
    ok: true,
    database: "up",
    at: result.rows[0].at.toISOString(),
    migrations,
    pool: {
      total: db.pool.totalCount,
      idle: db.pool.idleCount,
      waiting: db.pool.waitingCount
    }
  };
});

route("GET", "/api/admin/session", async ({ user }) => ({
  user: user ? { name: user.name, phone: user.phone, role: user.role } : null
}));
route("GET", "/api/auth/session", async ({ user, authUser }) => ({
  adminRequired: !user && Boolean(authUser && adminAuthUserIds().has(authUser.id)),
  user: user ? { name: user.name, phone: user.phone, role: user.role } : null,
  profileRequired: Boolean(authUser && !user),
  emailLinkAvailable: Boolean(!user && authUser && !adminAuthUserIds().has(authUser.id) &&
    await accountLinking.emailTarget(authUser)),
  authUser: authUser ? {
    id: authUser.id, name: authUser.name || "", email: authUser.email || "",
    emailVerified: authUser.emailVerified === true
  } : null
}));

async function customerEmailTarget(authUser) {
  if (!authUser?.id) throw new HttpError(401, "Sign in before linking a profile.");
  if (!authUser.emailVerified || adminAuthUserIds().has(authUser.id)) {
    throw new HttpError(403, "Use a verified customer email to continue.");
  }
  const target = await accountLinking.emailTarget(authUser);
  if (!target) throw new HttpError(409, "No eligible profile matches your sign-in email.");
  return target;
}

route("POST", "/api/auth/link/email/request", async ({ req, authUser }) => {
  await customerEmailTarget(authUser);
  if (await overLimit(db, "email-link-send:" + authUser.id, 1, 60)) {
    throw new HttpError(429, "Wait a minute before requesting another code.");
  }
  await profileEmailOtp(req, authUser);
  return { ok: true };
});

route("POST", "/api/auth/link/email/verify", async ({ req, res, authUser, body }) => {
  const target = await customerEmailTarget(authUser);
  if (typeof body.code !== "string" || !/^\d{6}$/.test(body.code)) throw new HttpError(400, "Enter the six-digit email code.");
  if (await overLimit(db, "email-link-check:" + authUser.id, 5, 300)) {
    throw new HttpError(429, "Too many attempts. Try again in five minutes.");
  }
  const cookies = await profileEmailOtp(req, authUser, body.code);
  await accountLinking.attachVerifiedEmail(authUser, target);
  if (cookies.length) res.setHeader("Set-Cookie", cookies);
  return { ok: true };
});

route("POST", "/api/auth/link/request", async ({ authUser, body }) =>
  accountLinking.request({ authUser, phone: body.phone })
);

route("POST", "/api/auth/link/verify", async ({ authUser, body }) =>
  accountLinking.verify({ authUser, challengeId: body.challengeId, code: body.code })
);

route("POST", "/api/auth/link/admin", async ({ authUser, user }) => {
  if (user?.role !== "admin") throw new HttpError(401, "Sign in at the admin portal first.");
  const linked = await accountLinking.linkAdmin({ authUser, allowedAuthUserIds: adminAuthUserIds() });
  await recordAdminAction(db, {
    actorUserId: user.id,
    actorLabel: user.name,
    action: "admin.link",
    targetTable: "users",
    targetId: linked?.user?.phone || null,
    after: { role: "admin", authUserId: authUser?.id || null }
  });
  return linked;
});

route("POST", "/api/auth/profile", async ({ authUser, body }) => {
  if (!authUser?.id) throw new HttpError(401, "Sign in with email before creating your GoRide profile.");

  const linked = await db.query(
    "select id, name, phone, role from users where neon_auth_user_id = $1",
    [authUser.id]
  );
  if (adminAuthUserIds().has(authUser.id) || linked.rows[0]?.role === "admin") {
    throw new HttpError(403, "Use the admin portal to set up your staff profile.");
  }
  if (linked.rowCount) {
    const row = linked.rows[0];
    return { user: { name: row.name, phone: row.phone, role: row.role } };
  }

  if (authUser.emailVerified !== true || !authUser.email?.trim()) {
    throw new HttpError(403, "Verify your sign-in email before saving a profile.");
  }
  const name = clean(body.name || authUser.name, 80);
  const phone = clean(body.phone, 30);
  const role = clean(body.accountType, 20) || "passenger";
  if (name.length < 2) throw new HttpError(400, "Enter your name.");
  if (!/^[0-9+() .-]{7,30}$/.test(phone)) throw new HttpError(400, "Enter a valid contact phone number.");
  if (!["passenger", "driver"].includes(role)) throw new HttpError(400, "Choose Passenger or Driver.");

  // Serialize profile creation by phone so concurrent sign-ups cannot claim
  // the same contact number under different roles.
  try {
    const row = await db.withClient(async client => {
      await client.query("begin");
      try {
        await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [phone]);
        const existingPhone = await client.query(
          `select 1 from users where phone = $1
           union all
           select 1 from driver_applications where phone = $1
           union all
          select 1 from rides where passenger_phone = $1 or driver_phone = $1
           union all
          select 1 from driver_status where phone = $1
           union all
          select 1 from driver_locations where phone = $1
           limit 1`,
          [phone]
        );
        if (existingPhone.rowCount) {
          throw new HttpError(409, "This number is already in use. Sign in with the original email or contact GoRide support for an identity check.");
        }
        const inserted = await client.query(
          `insert into users (name, phone, role, password_hash, neon_auth_user_id, email)
           values ($1, $2, $3, $4, $5, case when $6::boolean then lower(nullif(btrim($7), '')) else null end)
           returning name, phone, role`,
          [name, phone, role, "neon-auth-only:" + crypto.randomBytes(24).toString("hex"), authUser.id, authUser.emailVerified === true, clean(authUser.email, 320)]
        );
        await client.query("commit");
        return inserted.rows[0];
      } catch (err) {
        await client.query("rollback");
        throw err;
      }
    });
    return { user: { name: row.name, phone: row.phone, role: row.role } };
  } catch (err) {
    if (err.code === "23505") throw new HttpError(409, "This GoRide profile is already linked or the phone number is in use.");
    throw err;
  }
});

route("POST", "/api/auth/lookup", async () => {
  throw new HttpError(410, "Phone/password sign-in has been retired. Use Neon email sign-in.");
});

route("POST", "/api/driver-insights", async ({ user, req, body }) => {
  if (user.role !== "driver") throw new HttpError(403, "Only drivers can request demand insights.");

  const configuredToken = String(process.env.GORIDE_INSIGHTS_ACCESS_TOKEN || "");
  if (!configuredToken) throw new HttpError(503, "Driver insights are not configured on the server.");
  const authorization = String(req.headers.authorization || "");
  const suppliedToken = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  const expected = Buffer.from(configuredToken);
  const supplied = Buffer.from(suppliedToken);
  if (!supplied.length || supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
    throw new HttpError(403, "A valid private insights access token is required.");
  }

  if (!Array.isArray(body.zones) || body.zones.length < 1 || body.zones.length > 10) {
    throw new HttpError(400, "Provide between 1 and 10 areas.");
  }
  const zones = body.zones.map(item => ({
    zone: clean(item?.zone, 60),
    demand: Number(item?.demand),
    availableDrivers: Number(item?.availableDrivers)
  }));
  if (!zones.length || zones.some(item => !item.zone ||
      !Number.isInteger(item.demand) || !Number.isInteger(item.availableDrivers) ||
      item.demand < 0 || item.availableDrivers < 0 || item.demand > 500 || item.availableDrivers > 500)) {
    throw new HttpError(400, "Provide up to 10 areas with whole-number demand and driver counts from 0 to 500.");
  }

  const apiKey = String(process.env.GEMINI_API_KEY || "");
  if (!apiKey) throw new HttpError(503, "Gemini insights are not configured on the server.");
  const prompt = "You are a cautious ride-demand assistant for a driver in Biratnagar, Nepal. Analyze only these aggregate area counts and give concise, practical positioning suggestions. Do not guarantee income, infer personal traits, or encourage unsafe driving. Clearly state that counts are estimates. Data: " + JSON.stringify(zones);
  let response;
  try {
    response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + geminiModels.textModel() + ":generateContent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
      signal: AbortSignal.timeout(15000)
    });
  } catch {
    throw new HttpError(502, "Gemini could not be reached. Please try again.");
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new HttpError(502, "Gemini could not generate insights.");
  const insights = payload.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("\n").trim();
  if (!insights) throw new HttpError(502, "Gemini returned no insight text.");
  return { insights };
});

route("GET", "/api/admin/overview", async ({ user, req }) => {
  if (user.role !== "admin") throw new HttpError(403, "Only an admin can view the operations console.");

  const url = new URL(req.url, "http://localhost");
  const section = ["users", "rides", "applications", "activity"].includes(url.searchParams.get("section"))
    ? url.searchParams.get("section")
    : "users";
  const query = String(url.searchParams.get("q") || "").trim().slice(0, 120);
  const status = String(url.searchParams.get("status") || "").trim().slice(0, 32);
  const page = Math.max(1, Math.min(10000, Number.parseInt(url.searchParams.get("page") || "1", 10) || 1));
  const limit = Math.max(10, Math.min(100, Number.parseInt(url.searchParams.get("limit") || "50", 10) || 50));
  const offset = (page - 1) * limit;

  const [users, rides, applications, online, revenue] = await Promise.all([
    db.query(`select
      count(*)::int as total,
      count(*) filter (where role = 'passenger')::int as passengers,
      count(*) filter (where role = 'driver')::int as drivers,
      count(*) filter (where role = 'admin')::int as admins
      from users`),
    db.query(`select
      count(*)::int as total,
      count(*) filter (where status = 'searching')::int as searching,
      count(*) filter (where status = 'accepted')::int as accepted,
      count(*) filter (where status = 'arrived')::int as arrived,
      count(*) filter (where status = 'in_progress')::int as in_progress,
      count(*) filter (where status in ('accepted', 'arrived', 'in_progress'))::int as active,
      count(*) filter (where status = 'completed')::int as completed,
      count(*) filter (where status = 'cancelled')::int as cancelled
      from rides`),
    db.query(`select
      count(*)::int as total,
      count(*) filter (where status = 'pending')::int as pending,
      count(*) filter (where status = 'under_review')::int as under_review,
      count(*) filter (where status = 'action_required')::int as action_required,
      count(*) filter (where status = 'approved')::int as approved,
      count(*) filter (where status = 'rejected')::int as rejected,
      count(*) filter (where status = 'suspended')::int as suspended
      from driver_applications`),
    db.query("select count(*)::int as total from driver_status where online = true"),
    db.query("select coalesce(sum(fare), 0)::bigint as gross_fare, coalesce(sum(commission), 0)::bigint as commission from rides where status = 'completed'")
  ]);

  let rows;
  let total = 0;
  if (section === "users") {
    const result = await db.query(
      `select id, name, phone, email, role, created_at,
              count(*) over()::int as total
         from users
        where ($1 = '' or name ilike '%' || $1 || '%' or phone ilike '%' || $1 || '%'
               or coalesce(email, '') ilike '%' || $1 || '%' or role ilike '%' || $1 || '%')
          and ($2 = '' or role = $2)
        order by created_at desc
        limit $3 offset $4`,
      [query, status, limit, offset]
    );
    rows = result.rows;
    total = Number(rows[0]?.total || 0);
  } else if (section === "rides") {
    const result = await db.query(
      `select id, passenger_phone, pickup, destination, vehicle, payment, fare,
              status, driver_phone, commission, driver_earning, rating,
              created_at, updated_at, completed_at, count(*) over()::int as total
         from rides
        where ($1 = '' or id ilike '%' || $1 || '%' or pickup ilike '%' || $1 || '%'
               or destination ilike '%' || $1 || '%' or coalesce(passenger_phone, '') ilike '%' || $1 || '%'
               or coalesce(driver_phone, '') ilike '%' || $1 || '%')
          and ($2 = '' or status = $2)
        order by created_at desc
        limit $3 offset $4`,
      [query, status, limit, offset]
    );
    rows = result.rows;
    total = Number(rows[0]?.total || 0);
  } else if (section === "applications") {
    const result = await db.query(
      `select id, name, phone, license, vehicle, vehicle_number, vehicle_model,
              vehicle_color, subscription_plan, status, admin_note, created_at, updated_at,
              count(*) over()::int as total
         from driver_applications
        where ($1 = '' or id ilike '%' || $1 || '%' or name ilike '%' || $1 || '%'
               or phone ilike '%' || $1 || '%' or vehicle ilike '%' || $1 || '%'
               or coalesce(vehicle_number, '') ilike '%' || $1 || '%'
               or coalesce(vehicle_model, '') ilike '%' || $1 || '%')
          and ($2 = '' or status = $2)
        order by updated_at desc
        limit $3 offset $4`,
      [query, status, limit, offset]
    );
    rows = result.rows;
    total = Number(rows[0]?.total || 0);
  } else {
    const result = await db.query(
      `select * from (
         select 'ride'::text as category, ride_id::text as record_id, status as action,
                note, actor_user_id::text as actor, created_at
           from ride_events
         union all
         select 'driver_application'::text, application_id::text, status,
                note, actor, created_at
           from application_events
         union all
         select 'account_link'::text, coalesce(target_user_id::text, challenge_id::text, id::text),
                action, ''::text, actor_auth_user_id, created_at
           from account_link_audit
       ) activity
       where ($1 = '' or category ilike '%' || $1 || '%' or record_id ilike '%' || $1 || '%'
              or action ilike '%' || $1 || '%' or note ilike '%' || $1 || '%')
       order by created_at desc
       limit $2 offset $3`,
      [query, limit, offset]
    );
    rows = result.rows;
    const count = await db.query(
      `select count(*)::int as total from (
         select 'ride'::text as category, ride_id::text as record_id, status as action, note
           from ride_events
         union all
         select 'driver_application'::text, application_id::text, status, note
           from application_events
         union all
         select 'account_link'::text, coalesce(target_user_id::text, challenge_id::text, id::text),
                action, ''::text
           from account_link_audit
       ) activity
       where ($1 = '' or category ilike '%' || $1 || '%' or record_id ilike '%' || $1 || '%'
              or action ilike '%' || $1 || '%' or note ilike '%' || $1 || '%')`,
      [query]
    );
    total = Number(count.rows[0].total);
  }

  return {
    generatedAt: new Date().toISOString(),
    summary: {
      users: users.rows[0],
      rides: rides.rows[0],
      applications: applications.rows[0],
      onlineDrivers: online.rows[0].total,
      completedFare: revenue.rows[0].gross_fare,
      commission: revenue.rows[0].commission
    },
    section,
    page,
    limit,
    total,
    rows: rows.map(({ total: _total, ...row }) => row)
  };
});

/** GET /api/admin/trends?days=14: one row per day (Nepal time) for the admin charts.
 * Ride counts are grouped by the day a ride was requested; fares by the day a trip was completed. */
route("GET", "/api/admin/trends", async ({ user, req }) => {
  if (user.role !== "admin") throw new HttpError(403, "Only an admin can view the operations console.");
  const url = new URL(req.url, "http://localhost");
  const asked = Number.parseInt(url.searchParams.get("days") || "14", 10);
  const days = [7, 14, 30, 90].includes(asked) ? asked : 14;
  const result = await db.query(
    `with days as (
       select generate_series(
                (now() at time zone 'Asia/Kathmandu')::date - ($1::int - 1),
                (now() at time zone 'Asia/Kathmandu')::date,
                interval '1 day')::date as day
     ),
     requested as (
       select (created_at at time zone 'Asia/Kathmandu')::date as day,
              count(*)::int as requested,
              count(*) filter (where status = 'completed')::int as completed,
              count(*) filter (where status in ('cancelled', 'declined'))::int as cancelled
         from rides
        where created_at >= now() - make_interval(days => $1::int + 1)
        group by 1
     ),
     earned as (
       select (completed_at at time zone 'Asia/Kathmandu')::date as day,
              coalesce(sum(fare), 0)::bigint as fare,
              coalesce(sum(commission), 0)::bigint as commission,
              coalesce(sum(driver_earning), 0)::bigint as driver_earning,
              count(*)::int as trips
         from rides
        where status = 'completed' and completed_at >= now() - make_interval(days => $1::int + 1)
        group by 1
     )
     select to_char(d.day, 'YYYY-MM-DD') as day,
            coalesce(r.requested, 0) as requested,
            coalesce(r.completed, 0) as completed,
            coalesce(r.cancelled, 0) as cancelled,
            coalesce(e.fare, 0) as fare,
            coalesce(e.commission, 0) as commission,
            coalesce(e.driver_earning, 0) as driver_earning,
            coalesce(e.trips, 0) as trips
       from days d
       left join requested r on r.day = d.day
       left join earned e on e.day = d.day
      order by d.day`,
    [days]
  );
  return {
    generatedAt: new Date().toISOString(),
    days,
    timezone: "Asia/Kathmandu",
    series: result.rows.map(row => ({
      day: row.day,
      requested: Number(row.requested),
      completed: Number(row.completed),
      cancelled: Number(row.cancelled),
      open: Math.max(0, Number(row.requested) - Number(row.completed) - Number(row.cancelled)),
      fare: Number(row.fare),
      commission: Number(row.commission),
      driverEarning: Number(row.driver_earning),
      trips: Number(row.trips)
    }))
  };
});


/* Instant Neighbour Dispatch (IND): rank in one pass, then broadcast concurrently. */
const DRIVER_OFFER_SECONDS = 20;
const DRIVER_OFFER_BATCH_SIZE = 3;
async function dispatchNextOffer(rideId, refill = false) {
  return db.withClient(async client => {
    await client.query("begin");
    try {
      await client.query("select pg_advisory_xact_lock(hashtext($1))", [String(rideId)]);
      const expired = await client.query(
        "update ride_offers set status = 'expired', responded_at = now() where ride_id = $1 and status = 'offered' and expires_at <= now()",
        [rideId]
      );
      const rideResult = await client.query(
        "select id, status, vehicle, pickup, pickup_lat, pickup_lng, requested_female_driver, dispatch_round, passenger_phone, share_lead from rides where id = $1 for update",
        [rideId]
      );
      const ride = rideResult.rows[0];
      if (!ride || ride.status !== "searching") {
        await client.query("commit");
        return null;
      }
      if (ride.share_lead) {
        // A rider who joined a shared ride is picked up by the driver who accepts the first booking.
        // If that booking ended without a driver, this rider goes back to their own fare and is offered alone.
        const lead = await client.query("select status from rides where id = $1", [ride.share_lead]);
        if (["searching", "accepted", "arrived", "in_progress"].includes(lead.rows[0]?.status)) {
          await client.query("commit");
          return { offered: false, reason: "shared_with_lead" };
        }
        await client.query("update rides set share_lead = null, fare = coalesce(solo_fare, fare), updated_at = now() where id = $1", [ride.id]);
      }
      const pending = await client.query(
        "select count(*)::int as total from ride_offers where ride_id = $1 and status = 'offered' and expires_at > now()",
        [rideId]
      );
      const occupied = pending.rows[0].total;
      if (occupied >= DRIVER_OFFER_BATCH_SIZE || (occupied && !refill && !expired.rowCount)) {
        await client.query("commit");
        return { offered: false, waiting: true };
      }
      const pickupLat = ride.pickup_lat == null ? null : Number(ride.pickup_lat);
      const pickupLng = ride.pickup_lng == null ? null : Number(ride.pickup_lng);
      if (!Number.isFinite(pickupLat) || !Number.isFinite(pickupLng)) {
        await client.query("commit");
        return { offered: false, reason: "pickup_coordinates_missing" };
      }
      const dispatchRound = Math.max(0, Number(ride.dispatch_round) || 0);
      // One query covers the full service radius. Pick the closest nonempty band
      // after vehicle, availability and passenger preferences have been applied.
      const radiusKm = matching.MAX_CANDIDATE_KM;
      const latDelta = radiusKm / 110.574;
      const lngDelta = radiusKm / Math.max(1, 111.320 * Math.cos(pickupLat * Math.PI / 180));
      const driverRows = await client.query(
        `select l.phone, l.name, l.lat, l.lng, l.heading_deg, a.vehicle, a.gender,
                coalesce(s.online, false) as online,
                (select count(*)::int from rides r where r.driver_phone = l.phone and r.status in ('accepted', 'arrived', 'in_progress')) as active_rides,
                (select round(avg(r.rating)::numeric, 2) from rides r where r.driver_phone = l.phone and r.status = 'completed' and r.rating is not null) as average_rating,
                (select count(*)::int from rides r where r.driver_phone = l.phone and r.status = 'completed' and r.rating is not null) as rating_count,
                (select count(*)::int from rides r where r.driver_phone = l.phone and r.status = 'completed') as completed_trips,
                (select count(*)::int from rides r where r.driver_phone = l.phone and r.status in ('completed', 'cancelled', 'accepted', 'arrived', 'in_progress')) as assigned_trips,
                (select count(*)::int from ride_offers o where o.driver_phone = l.phone and o.status = 'accepted') as accepted_offers,
                (select count(*)::int from ride_offers o where o.driver_phone = l.phone and o.status in ('accepted', 'declined', 'expired')) as responded_offers,
                extract(epoch from (now() - l.updated_at)) / 60 as last_seen_min
           from driver_locations l
           join driver_applications a on a.phone = l.phone and a.status = 'approved'
                and a.subscription_status = 'active' and a.subscription_expires_at > now()
                and a.subscription_plan <> 'demo_free'
           left join driver_status s on s.phone = l.phone
          where l.role = 'driver' and s.online = true
            and l.updated_at > now() - interval '2 minutes'
            and l.lat between $2 and $3 and l.lng between $4 and $5
            and not exists (select 1 from rides active where active.driver_phone = l.phone and active.status in ('accepted', 'arrived', 'in_progress'))
            and not exists (select 1 from ride_offers pending where pending.driver_phone = l.phone and pending.status = 'offered' and pending.expires_at > now())
            and not exists (select 1 from ride_offers prior where prior.ride_id = $1 and prior.driver_phone = l.phone)
            and l.phone <> $6`,
        [rideId, pickupLat - latDelta, pickupLat + latDelta, pickupLng - lngDelta, pickupLng + lngDelta, ride.passenger_phone]
      );
      const rideForRanking = { vehicle: ride.vehicle, pickupLat, pickupLng, requestedFemaleDriver: Boolean(ride.requested_female_driver) };
      const candidates = driverRows.rows.map(driver => ({
          phone: driver.phone, name: driver.name, vehicle: driver.vehicle,
          female: String(driver.gender || "").toLowerCase() === "female",
          lat: Number(driver.lat), lng: Number(driver.lng), online: driver.online,
          headingDeg: driver.heading_deg == null ? null : Number(driver.heading_deg),
          approved: true, activeRides: Number(driver.active_rides),
          rating: driver.average_rating == null ? 4 : Number(driver.average_rating),
          ratingCount: Number(driver.rating_count || 0),
          completedTrips: Number(driver.completed_trips || 0),
          assignedTrips: Number(driver.assigned_trips || 0),
          acceptedOffers: Number(driver.accepted_offers || 0),
          respondedOffers: Number(driver.responded_offers || 0),
          lastSeenMin: Number(driver.last_seen_min)
        }));
      // Rank once by straight line to find the nearest few, ask the road router for their
      // real arrival times in one request, then rank again. No road times: the first ranking stands.
      const nearest = matching.rankCandidates(rideForRanking, candidates)
        .sort((a, b) => a.distanceKm - b.distanceKm).slice(0, roadEta.MAX_DRIVERS);
      const roadTimes = nearest.length
        ? await roadEta.roadTimes({ lat: pickupLat, lng: pickupLng },
          nearest.map(item => candidates.find(driver => driver.phone === item.phone)), { vehicle: ride.vehicle })
        : new Map();
      const ranked = matching.rankCandidates(rideForRanking, candidates, { roadTimes });
      const round = occupied ? Math.max(0, dispatchRound - 1) : dispatchRound;
      const band = matching.dispatchBand(ranked, 4 + round * 4);
      const batch = band.candidates.slice(0, DRIVER_OFFER_BATCH_SIZE - occupied);
      if (!batch.length) {
        if (!occupied) await client.query("update rides set updated_at = now() where id = $1 and status = 'searching'", [rideId]);
        await client.query("commit");
        return { offered: false, reason: ride.requested_female_driver ? "preferred_driver_unavailable" : "no_eligible_driver", searchedRadiusKm: band.radiusKm };
      }
      // Different rides can be dispatched concurrently. Lock only the selected
      // drivers, then recheck their pending offers in a fresh statement snapshot.
      const locked = await client.query(
        "select phone from driver_status where phone = any($1::text[]) and online order by phone for update skip locked",
        [batch.map(candidate => candidate.phone)]
      );
      const phones = locked.rows.map(driver => driver.phone);
      const inserted = await client.query(
        `insert into ride_offers (ride_id, driver_phone, status, expires_at)
         select $1, phone, 'offered', now() + ($3 * interval '1 second')
           from unnest($2::text[]) as selected(phone)
          where not exists (select 1 from ride_offers pending where pending.driver_phone = selected.phone
                             and pending.status = 'offered' and pending.expires_at > now())
         on conflict (ride_id, driver_phone) do nothing returning driver_phone, expires_at`,
        [rideId, phones, DRIVER_OFFER_SECONDS]
      );
      if (inserted.rowCount && !occupied) {
        await client.query("update rides set dispatch_round = dispatch_round + 1 where id = $1 and status = 'searching'", [rideId]);
      }
      await client.query("commit");
      return inserted.rowCount
        ? { offered: true, batchSize: inserted.rowCount, searchedRadiusKm: band.radiusKm, expiresAt: inserted.rows[0].expires_at,
            drivers: inserted.rows.map(row => row.driver_phone) }
        : { offered: false, reason: "candidates_already_contacted" };
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  });
}

// A passenger becomes a driver applicant on the same account: same email, phone and ride
// history. Driving still needs an admin-approved application; drivers can keep booking rides.
// This only ever moves passenger -> driver, never to admin.
route("POST", "/api/account/become-driver", async ({ user, authUser }) => {
  if (user.role === "driver") return { user: { name: user.name, phone: user.phone, role: user.role }, alreadyDriver: true };
  if (user.role !== "passenger") throw new HttpError(403, "Only passenger accounts can apply to drive.");
  if (authUser?.emailVerified !== true) throw new HttpError(403, "Verify your email address before applying to drive.");
  const taken = await db.query("select 1 from users where phone = $1 and role = 'driver' and id <> $2 limit 1", [user.phone, user.id]);
  if (taken.rowCount) throw new HttpError(409, "This phone number already belongs to a driver account. Sign in to that account to drive.");
  const result = await db.query("update users set role = 'driver' where id = $1 and role = 'passenger' returning name, phone, role", [user.id]);
  if (!result.rowCount) throw new HttpError(409, "Your account changed. Refresh the page and try again.");
  return { user: result.rows[0] };
});

// Signed-in users edit their own display name and profile photo.
route("PATCH", "/api/profile", async ({ user, body }) => {
  let update;
  try {
    update = profile.readProfileUpdate(body);
  } catch (error) {
    if (error instanceof profile.ProfileError) throw new HttpError(400, error.message);
    throw error;
  }
  const sets = [];
  const values = [user.id];
  if ("name" in update) { values.push(update.name); sets.push(`name = $${values.length}`); }
  if ("avatar" in update) { values.push(update.avatar); sets.push(`avatar = $${values.length}`); }
  const result = await db.query(`update users set ${sets.join(", ")} where id = $1 returning name, phone, role, avatar`, values);
  if (!result.rowCount) throw new HttpError(404, "Profile not found.");
  const row = result.rows[0];
  return { user: { name: row.name, phone: row.phone, role: row.role, avatar: row.avatar || null } };
});

/** Cancel rides no driver accepted in time (lib/ride-expiry.js). Polls run it at most every 15 s; bookings force it. */
function expireRides(force = false) {
  return rideExpiry.expireStaleRides({
    db, env: process.env, sendSms: message => sms.sendSms(message),
    alertAdmin: (text, key) => bookingAlerts.alertAdmin({ text, key }, { env: process.env, sendSms: sms.sendSms })
  }, { force });
}

// Booking has already committed. A failed offer must not look like a failed
// booking to the rider. The next state poll can safely retry under the ride lock.
async function tryDispatch(id, refill = false) {
  try {
    return await dispatchNextOffer(id, refill);
  } catch (error) {
    console.error("Ride dispatch deferred", id, error.code || error.name);
    return null;
  }
}

const liveOfferSql = `exists (select 1 from ride_offers o where o.ride_id = r.id
  and o.status = 'offered' and o.expires_at > now()) as has_live_offer,
  (select count(*)::int from rides f where f.share_lead = r.id and f.status <> 'cancelled') as share_riders`;

route("GET", "/api/state", async ({ user }) => {
  const isAdmin = user.role === "admin";
  const isDriver = user.role === "driver";

  const applications = isAdmin
    ? await loadApplications()
    : await loadApplications("where phone = $1", [user.phone]);

  await expireRides();

  // Any active client poll can advance expired offers, so dispatch continues even
  // when the previously selected driver closes the app.
  // Rotate searches by last dispatch. Never let the oldest 25 searches (or
  // legacy rides without pickup coordinates) permanently block new requests.
  const openRideIds = await db.query(
    `select id from rides r where status = 'searching'
        and pickup_lat is not null and pickup_lng is not null
        and (not exists (select 1 from ride_offers o where o.ride_id = r.id and o.status = 'offered')
          or exists (select 1 from ride_offers o where o.ride_id = r.id and o.status = 'offered' and o.expires_at <= now()))
      order by updated_at asc, id limit 25`
  );
  for (const item of openRideIds.rows) await tryDispatch(item.id);

  let rides = [];
  if (isAdmin) {
    const result = await db.query(
      `select r.*, pu.name as passenger_name, du.name as driver_name, ${liveOfferSql}, ${trips.fields}
         from rides r
         left join lateral (select name from users where phone = r.passenger_phone order by (role = 'passenger') desc limit 1) pu on true
         ${trips.joins}
         left join users du on du.phone = r.driver_phone and du.role = 'driver'
        order by r.created_at desc limit 200`
    );
    rides = result.rows.map(row => mapRide(row, user));
  } else if (isDriver) {
    const online = await driverOnline(user.phone);
    const approved = await approvedDriver(user.phone);
    const showRequests = online && approved;
    const result = await db.query(
      `select r.*, pu.name as passenger_name, du.name as driver_name, ${liveOfferSql}, ${trips.fields}, mine.expires_at as offer_expires_at
         from rides r
         left join lateral (select name from users where phone = r.passenger_phone order by (role = 'passenger') desc limit 1) pu on true
         ${trips.joins}
         left join users du on du.phone = r.driver_phone and du.role = 'driver'
         left join ride_offers mine on mine.ride_id = r.id and mine.driver_phone = $1 and mine.status = 'offered' and mine.expires_at > now()
        where r.driver_phone = $1
           or r.passenger_phone = $1
           or ($2::boolean and r.passenger_phone <> $1 and exists (
             select 1 from ride_offers o
              where o.ride_id = r.id and o.driver_phone = $1
                and o.status = 'offered' and o.expires_at > now()
           ))
        order by r.created_at desc limit 100`,
      [user.phone, showRequests]
    );
    rides = result.rows.map(row => mapRide(row, user));
  } else {
    const result = await db.query(
      `select r.*, du.name as driver_name, ${liveOfferSql}, ${trips.fields}
         from rides r
         ${trips.joins}
         left join users du on du.phone = r.driver_phone and du.role = 'driver'
        where r.passenger_phone = $1
        order by r.created_at desc limit 100`,
      [user.phone]
    );
    rides = result.rows.map(row => mapRide(row, user));
  }

  const summary = await db.query(
    `select coalesce(sum(driver_earning), 0)::int as wallet, count(*)::int as completed
       from rides where driver_phone = $1 and status = 'completed'`,
    [user.phone]
  );

  // Location sharing is exposed through the role-scoped /api/locations route.
  // Do not duplicate live coordinates into the general state payload.
  const locations = { rows: [] };

  let driverQr = "";
  if (user.role === "passenger") {
    const completed = await db.query(
      `select a.qr_image
         from rides r
         join driver_applications a on a.phone = r.driver_phone
        where r.passenger_phone = $1 and r.status = 'completed'
        order by r.completed_at desc nulls last
        limit 1`,
      [user.phone]
    );
    driverQr = completed.rows[0]?.qr_image || "";
  }

  return {
    user: { name: user.name, phone: user.phone, role: user.role, avatar: (await db.query("select avatar from users where id = $1", [user.id])).rows[0]?.avatar || null },
    application: applications.find(app => app.phone === user.phone) || null,
    applications: isAdmin ? applications : [],
    rides,
    // Lets the browser correct for clock differences when counting down offers.
    serverTime: new Date().toISOString(),
    driver: {
      online: isDriver ? await driverOnline(user.phone) : false,
      pass: isDriver ? await driverPassState(user.phone) : null,
      ...(isDriver ? await driverSmsSetting(user.phone) : { smsMode: false, smsPhone: null }),
      wallet: summary.rows[0].wallet,
      completedRides: summary.rows[0].completed
    },
    locations: locations.rows.map(row => ({
      id: row.id,
      name: row.name,
      phone: row.phone,
      role: row.role,
      lat: row.lat,
      lng: row.lng,
      updatedAt: row.updated_at.getTime()
    })),
    driverQr
  };
});

route("POST", "/api/voice/turn", async ({ req, body }) => {
  const expected = String(process.env.VOICE_BOOKING_WEBHOOK_SECRET || "");
  const supplied = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  if (!expected || !supplied || suppliedBytes.length !== expectedBytes.length ||
      !crypto.timingSafeEqual(suppliedBytes, expectedBytes)) {
    throw new HttpError(401, "Voice assistant is not authorised.");
  }
  try {
    return await voiceAgent.handleTurn({
      callId: body.callId,
      callerPhone: body.callerPhone,
      callerVerified: body.callerVerified === true,
      utterance: body.utterance,
      sessionToken: body.sessionToken
    });
  } catch (error) {
    if (error.code === "GEMINI_NOT_CONFIGURED" || error.code === "GEMINI_REQUEST_FAILED") {
      throw new HttpError(503, "Nepali voice assistant is temporarily unavailable.");
    }
    throw new HttpError(400, error.message || "Could not process this voice turn.");
  }
});

route("POST", "/api/voice/bookings", async ({ req, body }) => {
  const expected = String(process.env.VOICE_BOOKING_WEBHOOK_SECRET || "");
  const supplied = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  if (!expected || !supplied || suppliedBytes.length !== expectedBytes.length ||
      !crypto.timingSafeEqual(suppliedBytes, expectedBytes)) {
    throw new HttpError(401, "Voice booking service is not authorised.");
  }
  if (body.callerVerified !== true) throw new HttpError(403, "Caller phone verification is required.");
  return createPhoneBooking(body);
});

/** Book a ride for a phone caller (voice or SMS). The caller is already verified by the channel.
 * receipt: send the "we received your booking" SMS (the SMS channel sends its own reply instead). */
async function createPhoneBooking(body, { receipt = true } = {}) {
  const callId = clean(body.callId, 160);
  if (!callId) throw new HttpError(400, "A unique call ID is required.");
  const callerPhone = sms.normalizeNepalPhone(body.callerPhone);
  const callerName = clean(body.callerName, 80);
  const previous = await db.query("select id, status, fare from rides where voice_call_id = $1", [callId]);
  if (previous.rowCount) return { ok: true, duplicate: true, rideId: previous.rows[0].id, status: previous.rows[0].status, fare: Number(previous.rows[0].fare) };
  // A ride from this number that no driver took in time must not block this new one.
  await expireRides(true);
  const pickupText = clean(body.pickup, 200);
  const destinationText = clean(body.destination, 200);
  // The caller's own words for the pickup, kept so the place AI can learn from the finished trip.
  const pickupPhrase = clean(body.pickupPhrase, 300) || pickupText;
  const vehicle = clean(body.vehicle, 30) || "Bike";
  const payment = clean(body.payment, 30) || "Cash";
  if (!pickupText || !destinationText) throw new HttpError(400, "Pickup and destination are required.");
  if (!["Bike", "Car", "Auto / E-rickshaw"].includes(vehicle)) throw new HttpError(400, "Choose a supported vehicle type.");
  const index = await placeIndex();
  const resolved = places.resolveTrip(pickupText, destinationText, index);
  if (resolved.problems.length || !resolved.pickup || !resolved.destination) {
    throw new HttpError(422, "Pickup or destination was not recognised. Ask for a clearer nearby landmark.");
  }
  const pickupCoords = { lat: resolved.pickup.place.lat, lng: resolved.pickup.place.lng };
  const destinationCoords = { lat: resolved.destination.place.lat, lng: resolved.destination.place.lng };
  const quote = pricing.quote(vehicle, pickupCoords, destinationCoords);
  if (!quote) throw new HttpError(422, "This route cannot be quoted. Ask for different stops.");
  const ride = await db.withClient(async client => {
    await client.query("begin");
    try {
      await client.query("select pg_advisory_xact_lock(hashtext($1))", ["voice-call:" + callId]);
      await client.query("select pg_advisory_xact_lock(hashtext($1))", ["booking:" + callerPhone]);
      const duplicate = await client.query("select id, status, fare from rides where voice_call_id = $1", [callId]);
      if (duplicate.rowCount) {
        await client.query("commit");
        return { duplicate: true, ...duplicate.rows[0] };
      }
      const existing = await client.query(
        "select 1 from rides where passenger_phone = $1 and status in ('searching','accepted','arrived','in_progress') limit 1",
        [callerPhone]
      );
      if (existing.rowCount) throw new HttpError(409, "This phone number already has an active GoRide booking.");
      const result = await client.query(
        "insert into rides (id, passenger_phone, pickup, destination, vehicle, payment, fare, status, requested_female_driver, pickup_lat, pickup_lng, destination_lat, destination_lng, chat, booking_source, voice_call_id, voice_passenger_name, pickup_phrase) values ($1,$2,$3,$4,$5,$6,$7,'searching',false,$8,$9,$10,$11,'[]'::jsonb,'phone',$12,$13,$14) returning id,pickup,destination,vehicle,fare,status",
        [newId("R"), callerPhone, resolved.pickup.place.name, resolved.destination.place.name, vehicle, payment, quote.fare, pickupCoords.lat, pickupCoords.lng, destinationCoords.lat, destinationCoords.lng, callId, callerName || null, pickupPhrase]
      );
      await client.query("commit");
      return result.rows[0];
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    }
  });
  if (!ride.duplicate) {
    const dispatched = await tryDispatch(ride.id);
    // Nobody at GoRide watched this booking happen, so tell the admin (and, if set, the offered drivers by SMS).
    await bookingAlerts.alertPhoneBooking({
      rideId: ride.id, pickup: ride.pickup, destination: ride.destination, vehicle: ride.vehicle, fare: Number(ride.fare),
      payment, callerPhone, callerName, offeredDrivers: dispatched?.drivers || []
    }, { env: process.env, sendSms: sms.sendSms });
    if (receipt) try {
      await sms.sendSms({
        to: callerPhone,
        text: "GoRide: We received your phone booking request. Ride ID: " + ride.id + ". Fare: NPR " + Number(ride.fare) + ". We are finding an available driver.",
        idempotencyKey: "phone-ride-received:" + ride.id
      });
    } catch (error) {
      console.warn("[phone-booking] received SMS not sent:", error.code || "SMS_ERROR");
    }
  }
  return {
    ok: true, duplicate: Boolean(ride.duplicate), rideId: ride.id,
    pickup: ride.pickup, destination: ride.destination, vehicle: ride.vehicle,
    fare: Number(ride.fare), status: ride.status,
    confirmation: "SMS is sent after a driver accepts the ride."
  };
}

/* ------------------------------ SMS booking ------------------------------ */
// A basic phone texts "Rani Mandir pachhadi bata Traffic Chowk bike"; see docs/SMS_BOOKING.md.

/** Cancel this phone's phone-booked ride while no driver has accepted it. */
async function cancelPhoneRide(phone) {
  const found = await db.query(
    "select id from rides where passenger_phone = $1 and booking_source = 'phone' and status = 'searching' order by created_at desc limit 1",
    [phone]
  );
  if (!found.rowCount) return { cancelled: false };
  const rideId = found.rows[0].id;
  const event = { sender: "Passenger", text: "Ride cancelled by passenger by SMS.", at: new Date().toISOString(), kind: "cancellation" };
  return db.withClient(async client => {
    await client.query("begin");
    try {
      await client.query("select pg_advisory_xact_lock(hashtext($1))", [String(rideId)]);
      const updated = await client.query(
        `update rides set status = 'cancelled', chat = coalesce(chat, '[]'::jsonb) || $2::jsonb, updated_at = now()
          where id = $1 and status = 'searching' and passenger_phone = $3 returning id`,
        [rideId, JSON.stringify([event]), phone]
      );
      if (updated.rowCount) {
        await client.query("update ride_offers set status = 'cancelled', responded_at = now() where ride_id = $1 and status = 'offered'", [rideId]);
      }
      await client.query("commit");
      return { cancelled: updated.rowCount > 0, rideId };
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    }
  });
}

/** Book, ask, cancel or help for one inbound SMS, and text the reply. Shared by /api/sms/inbound and /api/sms/gateway. */
async function runSmsBooking({ from, text, messageId, sendReply = true, replyText = r => r }) {
  const placeDb = await placeDatabase();
  const out = await smsBooking.handleSms({ from, text, messageId }, {
    understand: t => placeRag.understand({ text: t }, { limit: 5 }, { db: placeDb }),
    book: b => createPhoneBooking({ ...b, callerVerified: true, payment: "Cash" }, { receipt: false }),
    cancel: phone => cancelPhoneRide(phone)
  });
  const reply = replyText(out.reply, out.action);
  let smsSent = false;
  if (sendReply) {
    try {
      await sms.sendSms({ to: from, text: reply, idempotencyKey: "sms-reply:" + messageId });
      smsSent = true;
    } catch (error) {
      console.warn("[sms-booking] reply not sent:", error.code || "SMS_ERROR");
    }
  }
  if (out.action === "handoff") console.warn("[sms-booking] hand over to a person:", out.reason || "unknown");
  return { ok: true, action: out.action, reason: out.reason || null, reply, rideId: out.rideId || null, smsSent };
}

/** POST /api/sms/inbound: the SMS gateway forwards a rider's text; GoRide books, asks or hands over, and replies by SMS. */
route("POST", "/api/sms/inbound", async ({ req, body }) => {
  if (!hasVoiceToken(req)) throw new HttpError(401, "SMS gateway is not authorised.");
  const from = sms.normalizeNepalPhone(body.from);
  const messageId = clean(body.messageId, 120);
  if (!messageId) throw new HttpError(400, "A unique message ID is required.");
  const text = clean(body.text, 300);
  return runSmsBooking({ from, text, messageId, sendReply: body.sendReply !== false });
});

/** Does this phone have a phone or SMS ride still waiting for a driver (the only time "0" means cancel)? */
async function hasSearchingPhoneRide(phone) {
  const found = await db.query(
    "select 1 from rides where passenger_phone = $1 and booking_source = 'phone' and status = 'searching' limit 1",
    [phone]
  );
  return found.rowCount > 0;
}

/* POST /api/sms/gateway: an Android phone running SMS Gateway for Android forwards each text it receives
 * (event sms:received, signed with X-Signature and X-Timestamp). The phone can be a personal phone, so only
 * texts that start with the GoRide keyword (or "0" from a rider whose ride is waiting) are read; the rest are
 * acknowledged and dropped, with nothing logged or stored about them. See lib/sms-gate.js. */
function readRawBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", chunk => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, "Request body is too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function handleSmsGateway(req, res) {
  try {
    if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST." });
    const key = String(process.env.SMSGATE_WEBHOOK_SIGNING_KEY || "");
    if (key.length < 16) return sendJson(res, 503, { error: "The phone SMS gateway is not set up." });
    const rawBody = await readRawBody(req);
    if (!smsGate.verifySignature({ rawBody, signature: req.headers["x-signature"], timestamp: req.headers["x-timestamp"], key })) {
      return sendJson(res, 401, { error: "SMS gateway signature is not valid." });
    }
    let event;
    try {
      event = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return sendJson(res, 400, { error: "Invalid JSON body." });
    }
    // Answer 200 to everything we drop, so the phone doesn't keep retrying a personal text.
    const msg = smsGate.readReceived(event);
    if (!msg) return sendJson(res, 200, { ok: true, ignored: "event" });
    const sim = Number(process.env.SMSGATE_SIM_NUMBER);
    const simNumber = Number.isInteger(sim) && sim >= 1 && sim <= 3 ? sim : null;
    // Personal texts are dropped here, before the database is touched.
    const decision = await smsGate.decide(msg, { simNumber, hasActiveRide: async phone => { await ensureDb(); return hasSearchingPhoneRide(phone); } });
    if (!decision.handle) return sendJson(res, 200, { ok: true, ignored: decision.reason });
    try {
      await ensureDb();
    } catch {
      // Not 2xx, so the phone retries this GoRide text later instead of losing it.
      return sendJson(res, 503, { error: "Service temporarily unavailable." });
    }
    // Ten GoRide texts per number per ten minutes keeps a loop or a prank from spending the SIM's balance.
    if (await overLimit(db, "smsgate:" + decision.from, 10, 600)) return sendJson(res, 200, { ok: true, ignored: "rate_limited" });
    const out = await runSmsBooking({
      from: decision.from,
      text: clean(decision.text, 300),
      messageId: "smsgate:" + msg.messageId,
      replyText: (reply, action) => smsGate.withKeywordHint(action, reply)
    });
    return sendJson(res, 200, out);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error("sms gateway failed:", err.code || err.message);
    return sendJson(res, status, { error: status === 500 ? "Something went wrong on the server." : err.message });
  }
}


function verifyVoipbinWebhookSecret(body) {
  const expected = String(process.env.VOIPBIN_WEBHOOK_SECRET || "");
  const supplied = String(body.secret || "");
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  if (!expected || expectedBytes.length < 32 || suppliedBytes.length !== expectedBytes.length ||
      !crypto.timingSafeEqual(suppliedBytes, expectedBytes)) {
    throw new HttpError(401, "VoIPBin webhook is not authorised.");
  }
  return expected;
}

function hashVoipbinOtp(secret, callId, phone, code) {
  return crypto.createHmac("sha256", secret)
    .update([callId, phone, code].join(":"))
    .digest("hex");
}

function validPhoneBookingFields(body) {
  let callerPhone;
  try {
    callerPhone = sms.normalizeNepalPhone(body.callerPhone);
  } catch {
    throw new HttpError(400, "A valid Nepali mobile number is required.");
  }
  const fields = {
    callId: clean(body.callId, 160),
    callerPhone,
    callerName: clean(body.callerName, 80),
    pickup: clean(body.pickup, 200),
    destination: clean(body.destination, 200),
    vehicle: clean(body.vehicle, 30),
    payment: clean(body.payment, 30)
  };
  if (!fields.callId) throw new HttpError(400, "A unique call ID is required.");
  if (!fields.callerName || !fields.pickup || !fields.destination) {
    throw new HttpError(400, "Name, pickup and destination are required.");
  }
  if (!["Bike", "Car", "Auto / E-rickshaw"].includes(fields.vehicle)) {
    throw new HttpError(400, "Choose a supported vehicle type.");
  }
  if (!["Cash", "Digital payment"].includes(fields.payment)) {
    throw new HttpError(400, "Choose a supported payment method.");
  }
  return fields;
}

route("POST", "/api/voice/voipbin/otp/start", async ({ body }) => {
  const secret = verifyVoipbinWebhookSecret(body);
  if (String(body.bookingConfirmed).toLowerCase() !== "true") {
    return { ok: false, say: "बुकिङको मौखिक पुष्टि प्राप्त भएन। कृपया फेरि कल गर्नुहोस्।" };
  }
  let fields;
  try {
    fields = validPhoneBookingFields(body);
  } catch {
    return { ok: false, say: "फोन नम्बर वा बुकिङ विवरण मान्य भएन। कृपया फेरि कल गर्नुहोस्।" };
  }
  await db.query("delete from voice_phone_verifications where created_at < now() - interval '1 day'");
  const pending = await db.query(
    `select 1 from voice_phone_verifications
      where call_id = $1 and phone = $2 and expires_at > now()
        and verified_at is null and attempts < 5
      limit 1`,
    [fields.callId, fields.callerPhone]
  );
  if (pending.rowCount) {
    return {
      ok: true,
      say: "तपाईंको फोन नम्बरमा पुष्टि कोड पठाइएको छ। कृपया फोनको keypad बाट छ अङ्कको कोड टाइप गर्नुहोस्।",
      expiresIn: 300
    };
  }
  const recent = await db.query(
    "select count(*)::int as count from voice_phone_verifications where phone = $1 and created_at > now() - interval '10 minutes'",
    [fields.callerPhone]
  );
  if (Number(recent.rows[0]?.count || 0) >= 3) {
    return {
      ok: false,
      say: "यो नम्बरमा धेरै पटक पुष्टि कोड पठाइसकिएको छ। कृपया केही समयपछि फेरि प्रयास गर्नुहोस्।"
    };
  }

  const code = sms.createOtp();
  await db.query(
    `insert into voice_phone_verifications (call_id, phone, otp_hash, expires_at, attempts, verified_at, created_at)
     values ($1, $2, $3, now() + interval '5 minutes', 0, null, now())
     on conflict (call_id) do update
       set phone = excluded.phone, otp_hash = excluded.otp_hash,
           expires_at = excluded.expires_at, attempts = 0,
           verified_at = null, created_at = now()`,
    [fields.callId, fields.callerPhone, hashVoipbinOtp(secret, fields.callId, fields.callerPhone, code)]
  );
  try {
    await sms.sendOtp({
      to: fields.callerPhone,
      code,
      purpose: "GoRide phone booking verification",
      idempotencyKey: "goride-voice-otp:" + fields.callId + ":" + crypto.randomBytes(6).toString("hex")
    });
  } catch (error) {
    await db.query("delete from voice_phone_verifications where call_id = $1 and phone = $2", [fields.callId, fields.callerPhone]);
    console.warn("[voipbin-otp] SMS could not be sent:", error.code || "SMS_ERROR");
    return {
      ok: false,
      say: "अहिले पुष्टि सन्देश पठाउन सकिएन। कृपया केही समयपछि फेरि प्रयास गर्नुहोस्।"
    };
  }
  return {
    ok: true,
    say: "तपाईंको फोन नम्बरमा छ अङ्कको पुष्टि कोड पठाइएको छ। कृपया फोनको keypad बाट कोड टाइप गर्नुहोस्।",
    expiresIn: 300
  };
});

route("POST", "/api/voice/voipbin/otp/booking", async ({ body }) => {
  const secret = verifyVoipbinWebhookSecret(body);
  if (String(body.bookingConfirmed).toLowerCase() !== "true") {
    throw new HttpError(403, "The caller has not confirmed the booking.");
  }
  const fields = validPhoneBookingFields(body);
  const code = String(body.otp || "").trim();
  if (!/^\d{6}$/.test(code)) return { ok: false, say: "कृपया छ अङ्कको पुष्टि कोड टाइप गर्नुहोस्।" };

  const existing = await db.query(
    "select id, status, fare from rides where voice_call_id = $1",
    [fields.callId]
  );
  if (existing.rowCount) {
    const ride = existing.rows[0];
    return {
      ok: true, duplicate: true, rideId: ride.id, status: ride.status, fare: Number(ride.fare),
      say: "तपाईंको GoRide बुकिङ पहिले नै प्राप्त भइसकेको छ। राइड नम्बर " + ride.id + "। धन्यवाद।"
    };
  }

  const challenge = await db.query(
    `select otp_hash, attempts
       from voice_phone_verifications
      where call_id = $1 and phone = $2 and expires_at > now()
        and verified_at is null and attempts < 5
      limit 1`,
    [fields.callId, fields.callerPhone]
  );
  if (!challenge.rowCount) return { ok: false, say: "पुष्टि कोडको समय सकिएको छ वा उपलब्ध छैन। कृपया फेरि कल गरेर बुकिङ सुरु गर्नुहोस्।" };

  const expectedHash = Buffer.from(challenge.rows[0].otp_hash, "hex");
  const suppliedHash = Buffer.from(hashVoipbinOtp(secret, fields.callId, fields.callerPhone, code), "hex");
  if (expectedHash.length !== suppliedHash.length || !crypto.timingSafeEqual(expectedHash, suppliedHash)) {
    await db.query(
      "update voice_phone_verifications set attempts = least(attempts + 1, 5) where call_id = $1",
      [fields.callId]
    );
    return { ok: false, say: "पुष्टि कोड मिलेन। कृपया फेरि सही कोड प्रयोग गरेर बुकिङ गर्नुहोस्।" };
  }

  const bookingSecret = String(process.env.VOICE_BOOKING_WEBHOOK_SECRET || "");
  if (bookingSecret.length < 32) {
    throw new HttpError(503, "GoRide phone booking is not configured.");
  }
  const bookingRoute = matchRoute("POST", "/api/voice/bookings");
  if (!bookingRoute) throw new HttpError(500, "Phone booking handler is unavailable.");
  let result;
  try {
    result = await bookingRoute.handler({
      req: { headers: { authorization: "Bearer " + bookingSecret } },
      body: {
        callId: fields.callId,
        callerPhone: fields.callerPhone,
        callerName: fields.callerName,
        callerVerified: true,
        pickup: fields.pickup,
        destination: fields.destination,
        vehicle: fields.vehicle,
        payment: fields.payment
      }
    });
  } catch (error) {
    if (error instanceof HttpError && error.status === 409) {
      return { ok: false, say: "यो फोन नम्बरबाट पहिले नै एउटा राइड चलिरहेको छ। कृपया हालको राइड पूरा भएपछि फेरि कल गर्नुहोस्।" };
    }
    if (error instanceof HttpError && error.status === 422) {
      return { ok: false, say: "पिकअप वा गन्तव्यको स्थान स्पष्ट भएन। कृपया नजिकको चिनिने ठाउँ बताएर फेरि बुकिङ गर्नुहोस्।" };
    }
    throw error;
  }
  await db.query(
    "update voice_phone_verifications set verified_at = now() where call_id = $1 and phone = $2",
    [fields.callId, fields.callerPhone]
  );
  return {
    ...result,
    say: "धन्यवाद। तपाईंको GoRide बुकिङ प्राप्त भयो। राइड नम्बर " + result.rideId +
      "। अनुमानित भाडा " + Number(result.fare) + " रुपैयाँ हो। चालक खोजिँदैछ।"
  };
});


route("POST", "/api/rides", async ({ user, authUser, body }) => {
  // Any verified account can book: passengers, and drivers or admins whose sign-in email is verified.
  const canBook = user.role === "passenger" || (["driver", "admin"].includes(user.role) && authUser?.emailVerified === true);
  if (!canBook) throw new HttpError(403, "Verify your email address to book a ride.");

  const pickup = clean(body.pickup, 200);
  const destination = clean(body.destination, 200);
  if (!pickup || !destination) throw new HttpError(400, "Enter both pickup and destination.");

  const vehicle = clean(body.vehicle, 30) || "Bike";
  const payment = clean(body.payment, 30) || "Cash";
  const { pickupCoords, destinationCoords, expectedFare } = body;
  if (!pricing.isPin(pickupCoords) || !pricing.isPin(destinationCoords)) {
    throw new HttpError(400, "Choose both stops from suggestions or pin them on the map.");
  }
  const quote = pricing.quote(vehicle, pickupCoords, destinationCoords);
  if (!quote) throw new HttpError(400, "Choose different stops and a supported ride type.");
  if (expectedFare !== undefined && expectedFare !== quote.fare) {
    throw new HttpError(409, "The fare has changed. Reload and review the new price before requesting.");
  }

  const sharing = sharedRides.readChoice(body, vehicle);
  await expireRides(true);
  const note = clean(body.pickupNote, 120);
  const chat = note ? [{ kind: "pickup_note", sender: "Pickup instructions", text: note, at: new Date().toISOString() }] : [];
  const ride = await db.withClient(async client => {
    await client.query("begin");
    try {
      // Serialize bookings for one passenger across tabs and server instances.
      await client.query("select pg_advisory_xact_lock(hashtext($1))", ["booking:" + user.phone]);
      const existing = await client.query(
        `select 1 from rides where passenger_phone = $1
           and status in ('searching', 'accepted', 'arrived', 'in_progress') limit 1`,
        [user.phone]
      );
      if (existing.rowCount) throw new HttpError(409, "You already have a ride. Check its progress before booking again.");
      const result = await client.query(
        `insert into rides (id, passenger_phone, pickup, destination, vehicle, payment, fare, status,
                            requested_female_driver, pickup_lat, pickup_lng, destination_lat, destination_lng, chat,
                            share_ride, women_only, solo_fare)
         values ($1, $2, $3, $4, $5, $6, $7, 'searching', $8, $9, $10, $11, $12, $13::jsonb, $14, $15, $7) returning *`,
        [newId("R"), user.phone, pickup, destination, vehicle, payment, quote.fare,
          Boolean(body.requestedFemaleDriver) || sharing.womenOnly,
          pickupCoords.lat, pickupCoords.lng, destinationCoords.lat, destinationCoords.lng, JSON.stringify(chat),
          sharing.share, sharing.womenOnly]
      );
      await trips.savePreferences(client, result.rows[0].id, body);
      let saved = result.rows[0];
      if (sharing.share) saved = await joinSharedRide(client, saved) || saved;
      await client.query("commit");
      return saved;
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  });
  // A rider who joined a shared ride rides along with its driver; only the first booking is offered to drivers.
  if (!ride.share_lead) await tryDispatch(ride.id);
  return mapRide(ride, user);
});

/** Pair a new shared booking with an open one going the same way (lib/shared-rides.js). Inside the booking transaction. */
async function joinSharedRide(client, ride) {
  const pickupLat = Number(ride.pickup_lat), pickupLng = Number(ride.pickup_lng);
  const latDelta = sharedRides.MAX_PICKUP_GAP_KM / 110.574;
  const lngDelta = sharedRides.MAX_PICKUP_GAP_KM / (111.320 * Math.cos(pickupLat * Math.PI / 180));
  const open = await client.query(
    `select * from rides l
      where l.status = 'searching' and l.share_ride and l.share_lead is null and l.id <> $1
        and l.passenger_phone <> $2 and l.vehicle = $3 and l.women_only = $4
        and l.created_at > now() - ($5 * interval '1 minute')
        and l.pickup_lat between $6 and $7 and l.pickup_lng between $8 and $9
        and not exists (select 1 from rides f where f.share_lead = l.id and f.status <> 'cancelled')
      order by l.created_at limit 5
      for update skip locked`,
    [ride.id, ride.passenger_phone, ride.vehicle, Boolean(ride.women_only), sharedRides.MAX_WAIT_MIN,
      pickupLat - latDelta, pickupLat + latDelta, pickupLng - lngDelta, pickupLng + lngDelta]
  );
  const point = (lat, lng) => ({ lat: Number(lat), lng: Number(lng) });
  const lead = open.rows.find(row => sharedRides.samePath(
    { pickup: point(row.pickup_lat, row.pickup_lng), destination: point(row.destination_lat, row.destination_lng) },
    { pickup: point(ride.pickup_lat, ride.pickup_lng), destination: point(ride.destination_lat, ride.destination_lng) }
  ));
  if (!lead) return null;
  await client.query("update rides set fare = $2, updated_at = now() where id = $1",
    [lead.id, sharedRides.sharedFare(lead.solo_fare ?? lead.fare)]);
  const joined = await client.query(
    "update rides set share_lead = $2, fare = $3, updated_at = now() where id = $1 returning *",
    [ride.id, lead.id, sharedRides.sharedFare(ride.solo_fare ?? ride.fare)]
  );
  return joined.rows[0];
}

/** After a cancellation: the other rider goes back to their own fare, and a rider left waiting is offered to drivers again. */
async function releaseSharedRide(ride) {
  if (!ride?.share_ride) return;
  const live = ["searching", "accepted", "arrived", "in_progress"];
  try {
    if (ride.share_lead) {
      await db.query("update rides set fare = coalesce(solo_fare, fare), updated_at = now() where id = $1 and status = any($2::text[])",
        [ride.share_lead, live]);
      await db.query("update rides set share_lead = null where id = $1", [ride.id]);
      return;
    }
    const riders = await db.query(
      `update rides set share_lead = null, fare = coalesce(solo_fare, fare), updated_at = now()
        where share_lead = $1 and status = any($2::text[]) returning id, status`,
      [ride.id, live]
    );
    for (const row of riders.rows) if (row.status === "searching") await tryDispatch(row.id);
  } catch (error) {
    console.error("Shared ride release deferred", ride.id, error.code || error.name);
  }
}

// A contact needs only the bearer link. Keep its token in the POST body.
route("POST", "/api/trip-status", async ({ body }) => trips.follow(db, body.token));

route("PATCH", "/api/rides/:id", async ({ user, params, body }) => {
  const action = clean(body.action, 20);
  if (["share", "stop_share", "reset_pin"].includes(action)) {
    return trips.passengerAction(db, params.id, user.phone, action);
  }
  const result = await db.query("select * from rides where id = $1", [params.id]);
  const ride = result.rows[0];
  if (!ride) throw new HttpError(404, "Ride not found.");

  if (action === "chat") {
    const isPassenger = ride.passenger_phone === user.phone;
    const isDriver = user.role === "driver" && ride.driver_phone === user.phone;
    if (!isPassenger && !isDriver) throw new HttpError(403, "You are not a participant in this ride.");
    if (!["accepted", "arrived", "in_progress"].includes(ride.status)) {
      throw new HttpError(409, "Ride chat is available only while a ride is active.");
    }
    const message = clean(body.message, 300);
    if (!message) throw new HttpError(400, "Enter a message.");
    const item = { sender: isPassenger ? "Passenger" : "Driver", text: message, at: new Date().toISOString() };
    const saved = await db.query("update rides set chat = coalesce(chat, '[]'::jsonb) || $2::jsonb where id = $1 returning *", [ride.id, JSON.stringify([item])]);
    return mapRide(saved.rows[0], user);
  }

  if (action === "rate") {
    if (ride.passenger_phone !== user.phone) throw new HttpError(403, "Only the passenger who booked this ride can rate it.");
    if (ride.status !== "completed") throw new HttpError(409, "Only completed rides can be rated.");
    const rating = Number(body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new HttpError(400, "Rating must be between 1 and 5.");
    const saved = await db.query("update rides set rating = $2 where id = $1 and passenger_phone = $3 and status = 'completed' returning *", [ride.id, rating, user.phone]);
    return mapRide(saved.rows[0], user);
  }

  if (action === "accept") {
    if (user.role !== "driver") throw new HttpError(403, "Only drivers can accept rides.");
    if (ride.passenger_phone === user.phone) throw new HttpError(409, "You can't accept a ride you booked yourself.");
    if (!(await approvedDriver(user.phone))) {
      throw new HttpError(403, "Your driver application must be approved before accepting rides.");
    }
    if (!(await driverOnline(user.phone))) {
      throw new HttpError(403, "Go online before accepting a ride.");
    }
    if (!(await driverPassState(user.phone)).active) {
      throw new HttpError(403, "Your driver pass has ended. Buy a pass to accept rides.");
    }

    const accepted = await db.withClient(async client => {
      await client.query("begin");
      try {
        // Serialize acceptance for this ride so two drivers cannot win together.
        await client.query("select pg_advisory_xact_lock(hashtext($1))", [String(ride.id)]);
        const lockedRide = await client.query("select * from rides where id = $1 for update", [ride.id]);
        const currentRide = lockedRide.rows[0];
        if (!currentRide || currentRide.status !== "searching") {
          throw new HttpError(409, "This ride has already been accepted or is no longer available.");
        }
        const available = await client.query(
          "select phone from driver_status where phone = $1 and online for update", [user.phone]
        );
        if (!available.rowCount) throw new HttpError(409, "Go online before accepting a ride.");
        const offer = await client.query(
          "select id from ride_offers where ride_id = $1 and driver_phone = $2 and status = 'offered' and expires_at > now() for update",
          [ride.id, user.phone]
        );
        if (!offer.rowCount) throw new HttpError(409, "This offer expired. Wait for the next available request.");
        const existing = await client.query(
          "select id from rides where driver_phone = $1 and status in ('accepted', 'arrived', 'in_progress') and id <> $2 limit 1",
          [user.phone, ride.id]
        );
        if (existing.rowCount) throw new HttpError(409, "Complete your current ride before accepting another.");
        const updated = await client.query(
          `update rides
              set status = 'accepted', driver_phone = $2, accepted_at = now(), updated_at = now()
            where id = $1 and status = 'searching'
            returning *`,
          [ride.id, user.phone]
        );
        if (!updated.rowCount) throw new HttpError(409, "This ride is no longer available.");
        await client.query(
          "update ride_offers set status = case when driver_phone = $2 then 'accepted' else 'cancelled' end, responded_at = now() where ride_id = $1 and status = 'offered'",
          [ride.id, user.phone]
        );
        // Riders who joined this shared ride go with the same driver.
        await client.query(
          `update rides set status = 'accepted', driver_phone = $2, accepted_at = now(), updated_at = now()
            where share_lead = $1 and status = 'searching'`,
          [ride.id, user.phone]
        );
        await client.query(
          `insert into driver_status (phone, online, updated_at) values ($1, false, now())
           on conflict (phone) do update set online = false, updated_at = now()`,
          [user.phone]
        );
        const names = await client.query(
          `select pu.name as passenger_name, du.name as driver_name
             from rides r
             left join lateral (select name from users where phone = r.passenger_phone order by (role = 'passenger') desc limit 1) pu on true
             left join users du on du.phone = r.driver_phone and du.role = 'driver'
            where r.id = $1`,
          [ride.id]
        );
        await client.query("commit");
        return { ...updated.rows[0], ...names.rows[0] };
      } catch (error) {
        await client.query("rollback").catch(() => {});
        throw error;
      }
    });
    if (accepted.booking_source === "phone") {
      try {
        const driver = await db.query("select name from users where phone = $1 and role = 'driver' limit 1", [user.phone]);
        const driverName = driver.rows[0]?.name || "your driver";
        await sms.sendSms({
          to: accepted.passenger_phone,
          text: "GoRide: Your phone booking is confirmed. Passenger: " + (accepted.voice_passenger_name || "Customer") + ". Driver: " + driverName + ". Contact: " + user.phone + ". Ride ID: " + accepted.id + ". Pickup: " + accepted.pickup + ". Destination: " + accepted.destination + ".",
          idempotencyKey: "phone-ride-accepted:" + accepted.id
        });
      } catch (error) {
        console.warn("[phone-booking] confirmation SMS not sent:", error.code || "SMS_ERROR");
      }
      // The rider booked without the app, so text the driver the rider's number too (to the SMS-mode number if set).
      try {
        const setting = await driverSmsSetting(user.phone);
        await sms.sendSms({
          to: setting.smsMode && setting.smsPhone ? setting.smsPhone : user.phone,
          text: bookingAlerts.driverAcceptedText(accepted),
          idempotencyKey: "phone-ride-driver-contact:" + accepted.id
        });
      } catch (error) {
        console.warn("[phone-booking] driver contact SMS not sent:", error.code || "SMS_ERROR");
      }
    }
    return mapRide(accepted, user);
  }

  if (action === "decline") {
    if (user.role !== "driver") throw new HttpError(403, "Only drivers can decline rides.");
    if (!(await approvedDriver(user.phone)) || !(await driverOnline(user.phone))) {
      throw new HttpError(403, "Only approved drivers who are online can decline ride requests.");
    }
    if (ride.status !== "searching") throw new HttpError(409, "This ride is no longer available.");
    const declined = await db.query(
      `with declined as (
         update ride_offers set status = 'declined', responded_at = now()
          where ride_id = $1 and driver_phone = $2 and status = 'offered' and expires_at > now()
          returning ride_id, driver_phone
       )
       insert into ride_declines (ride_id, driver_phone)
       select ride_id, driver_phone from declined
       on conflict (ride_id, driver_phone) do nothing`,
      [ride.id, user.phone]
    );
    if (!declined.rowCount) throw new HttpError(409, "This offer is no longer available.");
    await tryDispatch(ride.id, true);
    return { id: ride.id, declined: true };
  }

  if (action === "arrive") {
    if (user.role !== "driver") throw new HttpError(403, "Only the assigned driver can mark arrival.");
    if (ride.status !== "accepted" || ride.driver_phone !== user.phone) {
      throw new HttpError(409, "Only your accepted ride can be marked as arrived.");
    }
    const updated = await db.query(
      `update rides set status = 'arrived', arrived_at = now()
        where id = $1 and status = 'accepted' and driver_phone = $2
        returning *`,
      [ride.id, user.phone]
    );
    if (!updated.rowCount) throw new HttpError(409, "This ride can no longer be marked as arrived.");
    return mapRide(updated.rows[0], user);
  }

  if (action === "start") {
    if (user.role !== "driver") throw new HttpError(403, "Only the assigned driver can start a ride.");
    if (ride.status !== "arrived" || ride.driver_phone !== user.phone) {
      throw new HttpError(409, "Mark your arrival before starting this trip.");
    }
    const started = await trips.startRide(db, ride.id, user.phone, body.pickupPin);
    // Where the driver really picked the rider up; the place AI learns from it when the trip completes.
    await placeRag.recordActualPickup(db, ride.id, user.phone)
      .catch(error => console.warn("[place-ai] actual pickup not recorded:", error.code || error.message));
    return mapRide(started, user);
  }

  if (action === "complete") {
    if (user.role !== "driver") throw new HttpError(403, "Only the assigned driver can complete rides.");
    if (ride.status !== "in_progress" || ride.driver_phone !== user.phone) {
      throw new HttpError(409, "Start the trip before completing it.");
    }
    const { commission, earning } = pricing.splitFare(ride.fare);
    const updated = await db.query(
      `update rides
          set status = 'completed', commission = $2, driver_earning = $3, completed_at = now()
        where id = $1 and status = 'in_progress' and driver_phone = $4
        returning *`,
      [ride.id, commission, earning, user.phone]
    );
    if (!updated.rowCount) throw new HttpError(409, "This ride is no longer assigned to you.");
    await placeRag.learnFromRide(db, updated.rows[0])
      .catch(error => console.warn("[place-ai] trip not learned:", error.code || error.message));
    return mapRide(updated.rows[0], user);
  }

  if (action === "broaden_search") {
    if (ride.passenger_phone !== user.phone) throw new HttpError(403, "Only the passenger who booked this ride can change the driver preference.");
    if (ride.status !== "searching" || !ride.requested_female_driver) throw new HttpError(409, "This ride cannot broaden its driver search.");
    const updated = await db.query("update rides set requested_female_driver = false where id = $1 and passenger_phone = $2 and status = 'searching' returning *", [ride.id, user.phone]);
    if (!updated.rowCount) throw new HttpError(409, "This ride is no longer searching.");
    await dispatchNextOffer(ride.id);
    return mapRide(updated.rows[0], user);
  }

  if (action === "cancel") {
    const isPassenger = ride.passenger_phone === user.phone;
    const isAssignedDriver = user.role === "driver" && ride.driver_phone === user.phone;
    if (!isPassenger && !isAssignedDriver) {
      throw new HttpError(403, "Only the passenger or assigned driver can cancel this ride.");
    }
    const allowedStatuses = isPassenger ? ["searching", "accepted", "arrived"] : ["accepted", "arrived"];
    if (!allowedStatuses.includes(ride.status)) throw new HttpError(409, "This ride can no longer be cancelled.");
    const cancellationEvent = {
      sender: isPassenger ? "Passenger" : "Driver",
      text: isPassenger ? "Ride cancelled by passenger." : "Ride cancelled by driver.",
      at: new Date().toISOString(),
      kind: "cancellation"
    };
    const cancelled = await db.withClient(async client => {
      await client.query("begin");
      try {
        // Use the dispatch lock so a concurrent offer cannot outlive a cancellation.
        await client.query("select pg_advisory_xact_lock(hashtext($1))", [String(ride.id)]);
        const updated = await client.query(
          `update rides
              set status = 'cancelled',
                  chat = coalesce(chat, '[]'::jsonb) || $3::jsonb,
                  updated_at = now()
            where id = $1 and status = any($4::text[])
              and ${isPassenger ? "passenger_phone" : "driver_phone"} = $2
            returning *`,
          [ride.id, user.phone, JSON.stringify([cancellationEvent]), allowedStatuses]
        );
        if (!updated.rowCount) throw new HttpError(409, "This ride can no longer be cancelled.");
        await client.query(
          "update ride_offers set status = 'cancelled', responded_at = now() where ride_id = $1 and status = 'offered'",
          [ride.id]
        );
        await client.query("commit");
        return updated.rows[0];
      } catch (error) {
        await client.query("rollback");
        throw error;
      }
    });
    await releaseSharedRide(cancelled);
    return mapRide(cancelled, user);
  }

  throw new HttpError(400, "Unknown ride action.");
});

route("POST", "/api/applications", async ({ user, body }) => {
  if (user.role !== "driver") throw new HttpError(403, "Only drivers can submit applications.");

  const existing = await db.query("select * from driver_applications where phone = $1", [user.phone]);
  const current = existing.rows[0];
  const fields = readDriverFields(body, { allowMissingQr: true });
  const qrImage = fields.qrImage || (current ? current.qr_image : "");

  if (current) {
    if (current.status !== "action_required") {
      throw new HttpError(
        409,
        `This application is ${APPLICATION_STATUSES.includes(current.status) ? current.status.replace("_", " ") : current.status}. Only applications marked Action required can be resubmitted.`
      );
    }
    await db.withClient(async client => {
      await client.query(
        `update driver_applications
            set name = $2, license = $3, vehicle = $4, vehicle_number = $5,
                vehicle_model = $6, vehicle_color = $7, gender = $8, qr_image = $9,
                subscription_plan = $10, status = 'pending', admin_note = '', updated_at = now()
          where id = $1`,
        [
          current.id,
          user.name,
          fields.license,
          fields.vehicle,
          fields.vehicleNumber,
          fields.vehicleModel,
          fields.vehicleColor,
          fields.gender,
          qrImage,
          fields.subscriptionPlan
        ]
      );
      await client.query(
        `insert into application_events (application_id, status, note, actor)
         values ($1, 'pending', 'Corrected application resubmitted by driver.', 'Applicant')`,
        [current.id]
      );
    });
  } else {
    const applicationId = newId("A");
    await db.withClient(async client => {
      await client.query(
        `insert into driver_applications
           (id, phone, name, license, vehicle, vehicle_number, vehicle_model, vehicle_color, gender, qr_image, subscription_plan)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          applicationId,
          user.phone,
          user.name,
          fields.license,
          fields.vehicle,
          fields.vehicleNumber,
          fields.vehicleModel,
          fields.vehicleColor,
          fields.gender,
          qrImage,
          fields.subscriptionPlan
        ]
      );
      await client.query(
        `insert into application_events (application_id, status, note, actor)
         values ($1, 'pending', 'Application submitted.', 'Applicant')`,
        [applicationId]
      );
    });
  }

  const [application] = await loadApplications("where phone = $1", [user.phone]);
  return application;
});

route("PATCH", "/api/applications/:id", async ({ user, params, body }) => {
  if (user.role !== "admin") throw new HttpError(403, "Only an admin can review applications.");

  const status = clean(body.status, 20);
  if (!REVIEW_STATUSES.includes(status)) throw new HttpError(400, "Choose a valid review decision.");

  let note = clean(body.note, 500);
  if (REASON_REQUIRED.includes(status) && !note) {
    throw new HttpError(400, "A reason is required for this decision.");
  }
  if (!note) {
    note = status === "under_review" ? "Application opened for admin review." : "Application approved by admin.";
  }

  const application = await db.query("select * from driver_applications where id = $1", [params.id]);
  if (!application.rowCount) throw new HttpError(404, "Application not found.");

  await db.withClient(async client => {
    await client.query(
      `update driver_applications
          set status = $2, admin_note = $3, updated_at = now()
        where id = $1`,
      [params.id, status, note]
    );
    await client.query(
      `insert into application_events (application_id, status, note, actor)
       values ($1, $2, $3, 'Admin')`,
      [params.id, status, note]
    );
    await recordAdminAction(client, {
      actorUserId: user.id,
      actorLabel: user.name || "Admin",
      action: "application.review",
      targetTable: "driver_applications",
      targetId: params.id,
      before: { status: application.rows[0].status },
      after: { status, note }
    });
  });

  if (status !== "approved") await setDriverOffline(application.rows[0].phone);

  const [updated] = await loadApplications("where id = $1", [params.id]);
  return updated;
});

route("POST", "/api/driver/availability", async ({ user, body }) => {
  if (user.role !== "driver") throw new HttpError(403, "Only drivers can change availability.");
  if (!(await approvedDriver(user.phone))) {
    throw new HttpError(403, "Your driver application must be approved by the admin first.");
  }

  const online = Boolean(body.online);
  if (online && !(await driverPassState(user.phone)).active) {
    throw new HttpError(403, "Buy a driver pass to go online and get ride offers.");
  }
  if (online) {
    await db.query(
      `insert into driver_status (phone, online, updated_at) values ($1, true, now())
       on conflict (phone) do update set online = true, updated_at = now()`, [user.phone]
    );
  } else {
    await setDriverOffline(user.phone);
  }
  return { online };
});

// Driver pass: an approved driver buys a day, week or month pass to go online and get ride offers,
// and keeps the whole fare. No payment gateway is connected: the pass is activated without payment (demo).
route("POST", "/api/driver/pass", async ({ user, body }) => {
  if (user.role !== "driver") throw new HttpError(403, "Only drivers can buy a pass.");
  const application = await db.query(
    "select vehicle, status, subscription_plan, subscription_status, subscription_expires_at from driver_applications where phone = $1",
    [user.phone]
  );
  const row = application.rows[0];
  if (row?.status !== "approved") throw new HttpError(403, "Your driver application must be approved before you buy a pass.");
  const plan = driverPass.findPlan(row.vehicle, body.plan);
  if (!plan) throw new HttpError(400, "Choose a day, week or month pass.");
  const period = driverPass.passPeriod(plan, driverPass.passState(row));
  const saved = await db.query(
    `update driver_applications
        set subscription_plan = $2, subscription_status = 'active',
            subscription_started_at = $3, subscription_expires_at = $4
      where phone = $1 and status = 'approved'
      returning vehicle, subscription_plan, subscription_status, subscription_expires_at`,
    [user.phone, plan.value, period.startedAt, period.expiresAt]
  );
  if (!saved.rowCount) throw new HttpError(409, "Your application changed. Refresh and try again.");
  return { pass: driverPass.passState(saved.rows[0]), price: plan.price, paid: false };
});

// Optional SMS mode for drivers with weak or no internet. Off by default, and it
// leaves availability and the online offer flow exactly as they are. Saving the
// setting needs no admin approval; it only records where SMS offers should go.
route("POST", "/api/driver/sms-mode", async ({ user, body }) => {
  if (user.role !== "driver") throw new HttpError(403, "Only drivers can change SMS mode.");
  const stored = await db.query("select sms_phone from driver_status where phone = $1", [user.phone]);
  let update;
  try {
    update = driverSmsMode.readSmsModeUpdate(body, { accountPhone: user.phone, storedPhone: stored.rows[0]?.sms_phone || null });
  } catch (error) {
    if (error instanceof driverSmsMode.SmsModeError) throw new HttpError(400, error.message);
    throw error;
  }
  let result;
  try {
    result = await db.query(
      `insert into driver_status (phone, online, sms_mode, sms_phone, updated_at) values ($1, false, $2, $3, now())
       on conflict (phone) do update set sms_mode = $2, sms_phone = coalesce($3, driver_status.sms_phone), updated_at = now()
       returning sms_mode, sms_phone`,
      [user.phone, update.enabled, update.phone]
    );
  } catch (error) {
    if (error.code === "23505") throw new HttpError(409, "Another driver already gets SMS offers on this number.");
    throw error;
  }
  return { smsMode: result.rows[0].sms_mode, smsPhone: result.rows[0].sms_phone || null };
});

// Exact coordinates never travel in the general state or demand feed.
route("GET", "/api/rides/:id/tracking", async ({ user, params }) => {
  const result = await db.query(
    `select l.lat, l.lng, l.updated_at, r.status
       from rides r
       left join driver_locations l on l.phone = r.driver_phone and l.role = 'driver'
        and l.updated_at >= r.accepted_at and l.updated_at > now() - interval '45 seconds'
        and exists (select 1 from driver_applications a where a.phone = l.phone and a.status = 'approved')
      where r.id = $1 and r.passenger_phone = $2
        and r.status in ('accepted', 'arrived', 'in_progress')`,
    [params.id, user.phone]
  );
  const row = result.rows[0];
  if (!row) throw new HttpError(404, "Live trip unavailable.");
  return {
    serverTime: Date.now(), status: row.status,
    position: row.updated_at ? { lat: Number(row.lat), lng: Number(row.lng), updatedAt: row.updated_at.getTime() } : null
  };
});

route("GET", "/api/locations", async ({ user }) => {
  if (user.role === "admin") {
    const result = await db.query(
      `select name, lat, lng, updated_at from driver_locations
        where role = 'driver' and updated_at > now() - interval '2 minutes'`
    );
    return result.rows.map(row => ({ name: row.name, lat: row.lat, lng: row.lng, updatedAt: row.updated_at.getTime() }));
  }
  if (user.role !== "driver") return [];
  // The demand panel counts nearby available drivers. It needs neither names
  // nor exact coordinates and must exclude drivers already on a trip.
  const result = await db.query(
    `select round(l.lat::numeric, 2) as lat, round(l.lng::numeric, 2) as lng
       from driver_locations l
       join driver_status s on s.phone = l.phone and s.online
       join driver_applications a on a.phone = l.phone and a.status = 'approved'
      where l.role = 'driver' and l.phone <> $1 and l.updated_at > now() - interval '2 minutes'
        and not exists (select 1 from rides active where active.driver_phone = l.phone
                         and active.status in ('accepted', 'arrived', 'in_progress'))`,
    [user.phone]
  );
  return result.rows.map(row => ({ lat: Number(row.lat), lng: Number(row.lng) }));
});

route("POST", "/api/locations", async ({ user, body }) => {
  const { lat, lng } = body;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new HttpError(400, "Latitude must be between -90 and 90 and longitude between -180 and 180.");
  }
  if (user.role !== "driver") throw new HttpError(403, "Only approved drivers can share a location.");

  if (user.role === "driver") {
    const approved = await approvedDriver(user.phone);
    const online = await driverOnline(user.phone);
    const activeRide = await db.query(
      "select 1 from rides where driver_phone = $1 and status in ('accepted', 'arrived', 'in_progress') limit 1",
      [user.phone]
    );
    if (!approved || (!online && !activeRide.rowCount)) {
      await db.query("delete from driver_locations where phone = $1 and role = 'driver'", [user.phone]);
      return { shared: false, reason: "Go online, or continue an active ride, to share your location." };
    }
  }

  // One location row per user. A row stored under another id (older data) would trip the
  // unique user_id index and fail every update, so replace it in the same transaction.
  const locationId = `${user.role}:${user.phone}`;
  await db.withClient(async client => {
    await client.query("begin");
    try {
      await client.query("delete from driver_locations where phone = $1 and role = $2 and id <> $3", [user.phone, user.role, locationId]);
      await client.query(
        `insert into driver_locations (id, name, phone, role, lat, lng, updated_at)
         values ($1, $2, $3, $4, $5, $6, now())
         on conflict (id) do update
           set name = excluded.name, lat = excluded.lat, lng = excluded.lng, updated_at = now(),
               -- Direction of travel from the last point, once the driver has moved about 20 m.
               heading_deg = case
                 when abs(excluded.lat - driver_locations.lat) + abs(excluded.lng - driver_locations.lng) < 0.0002
                   then driver_locations.heading_deg
                 else mod((degrees(atan2(
                   (excluded.lng - driver_locations.lng) * cos(radians(excluded.lat)),
                   excluded.lat - driver_locations.lat)) + 360)::numeric, 360)::real
               end`,
        [locationId, user.name, user.phone, user.role, lat, lng]
      );
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  });
  return { shared: true };
});

route("DELETE", "/api/locations/mine", async ({ user }) => {
  await db.query("delete from driver_locations where id = $1", [`${user.role}:${user.phone}`]);
  return { ok: true };
});

/* --------------------------- assistive features --------------------------- */

/* Place understanding for the phone/voice system (docs/PLACE_AI.md).
 * Read-only. Handled before the sign-in and same-origin checks. It retrieves from
 * Postgres when the database is ready within PLACE_DB_WAIT_MS and from memory
 * otherwise, so it stays up when Neon is down. Callers with the voice
 * service token are not rate limited; anonymous callers get 120 requests a minute
 * per address on each server instance, of which 20 may use the model. */
const understandHits = new Map();
const understandModelHits = new Map();
function placeRateExceeded(hits, req, max) {
  const now = Date.now();
  const key = clientAddress(req) || "unknown";
  const hit = hits.get(key);
  if (!hit || now - hit.start > 60000) {
    if (hits.size > 5000) hits.clear();
    hits.set(key, { start: now, count: 1 });
    return false;
  }
  hit.count++;
  return hit.count > max;
}
function understandLimited(req) {
  return !hasVoiceToken(req) && placeRateExceeded(understandHits, req, 120);
}
// Model calls cost money: anonymous callers get 20 a minute, then the rules answer alone.
function modelLimited(req) {
  return !hasVoiceToken(req) && placeRateExceeded(understandModelHits, req, 20);
}

async function handlePlaceUnderstand(req, res) {
  try {
    if (!["GET", "POST"].includes(req.method)) return sendJson(res, 405, { error: "Use GET or POST." });
    if (understandLimited(req)) {
      res.setHeader("Retry-After", "60");
      return sendJson(res, 429, { error: "Too many place lookups. Please try again shortly." });
    }
    let body = {};
    if (req.method === "POST") {
      body = await readBody(req);
    } else {
      const params = new URL(req.url, "http://localhost").searchParams;
      body = {
        text: params.get("text") || params.get("q") || "",
        pickup: params.get("pickup") || "",
        destination: params.get("destination") || "",
        limit: params.get("limit"),
        llm: params.get("llm"),
        near: params.get("lat") && params.get("lng") ? { lat: params.get("lat"), lng: params.get("lng") } : null
      };
    }
    const text = clean(body.text, 300);
    const pickup = clean(body.pickup, 300);
    const destination = clean(body.destination, 300);
    if (!text && !pickup && !destination) {
      throw new HttpError(400, "Send text, or pickup and/or destination.");
    }
    const near = body.near && typeof body.near === "object" ? body.near : null;
    const llm = body.llm === false || body.llm === "false" || body.llm === "0" || modelLimited(req) ? false : undefined;
    const placeDb = await placeDatabase();
    const result = await placeRag.understand(text ? { text } : { pickup, destination }, { limit: body.limit, near, llm }, { db: placeDb });
    return sendJson(res, 200, result);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error("place understanding failed:", err.message);
    return sendJson(res, status, { error: status === 500 ? "Something went wrong on the server." : err.message });
  }
}

/** POST /api/sms/preview: what GoRide would reply to a text, for the demo page. Books nothing, sends nothing. */
async function handleSmsPreview(req, res) {
  try {
    if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST." });
    if (understandLimited(req)) {
      res.setHeader("Retry-After", "60");
      return sendJson(res, 429, { error: "Too many lookups. Please try again shortly." });
    }
    const body = await readBody(req);
    const text = clean(body.text, 300);
    const llm = body.llm === false || modelLimited(req) ? false : undefined;
    const placeDb = await placeDatabase();
    const out = await smsBooking.handleSms({ from: "", text, messageId: "preview" }, {
      dryRun: true,
      understand: t => placeRag.understand({ text: t }, { limit: 5, llm }, { db: placeDb })
    });
    return sendJson(res, 200, { ok: true, preview: true, action: out.action, reason: out.reason || null, reply: out.reply });
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error("sms preview failed:", err.message);
    return sendJson(res, status, { error: status === 500 ? "Something went wrong on the server." : err.message });
  }
}

/** The database for place retrieval, or null when it is not ready within PLACE_DB_WAIT_MS:
 * place lookups then answer from memory instead of waiting on a cold or missing Neon. */
const PLACE_DB_WAIT_MS = 1500;
async function placeDatabase() {
  if (!process.env.DATABASE_URL) return null;
  let timer;
  try {
    const ready = await Promise.race([
      ensureDb().then(() => true),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), PLACE_DB_WAIT_MS); })
    ]);
    return ready ? db : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------ Call booking ------------------------------ */
// A rider phones GoRide and speaks in Nepali, Maithili or English; speech recognition turns each turn into
// text and lib/call-agent.js runs the conversation. See docs/CALL_BOOKING.md.

function callDeps(placeDb, llm) {
  return {
    understand: t => placeRag.understand({ text: t }, { limit: 5, llm }, { db: placeDb }),
    quote: (vehicle, from, to) => pricing.quote(vehicle, { lat: from.lat, lng: from.lng }, { lat: to.lat, lng: to.lng })
  };
}

/** Book what the caller agreed to, and turn the result into GoRide's last words on the call. */
async function bookCall(out, { callId, callerPhone }) {
  try {
    const ride = await createPhoneBooking({
      callId: "call:" + callId, callerPhone, callerName: "Phone caller", callerVerified: true,
      pickup: out.booking.pickup, destination: out.booking.destination, pickupPhrase: out.booking.pickupPhrase,
      vehicle: out.booking.vehicle, payment: "Cash"
    });
    return { ...out, action: "booked", rideId: ride.rideId, fare: ride.fare, say: callAgent.bookedSay(out.state, ride) };
  } catch (error) {
    if (error instanceof HttpError && error.status === 409) {
      console.warn("[call-booking] hand over to a person: active_ride");
      return { ...out, action: "handoff", reason: "active_ride", booking: undefined, say: callAgent.activeRideSay(out.state) };
    }
    if (error instanceof HttpError && error.status === 422) {
      console.warn("[call-booking] hand over to a person: not_bookable");
      return { ...out, action: "handoff", reason: "not_bookable", booking: undefined, say: callAgent.handoffSay(out.state) };
    }
    throw error;
  }
}

/** POST /api/admin/calls/turn: the call desk page (an admin beside the GoRide phone) sends one caller turn.
 * The admin types the caller ID shown on the phone; the ride is booked only after the caller says yes. */
route("POST", "/api/admin/calls/turn", async ({ body, user }) => {
  if (user.role !== "admin") throw new HttpError(403, "Only an admin can run the call desk.");
  let callerPhone;
  try { callerPhone = sms.normalizeNepalPhone(body.callerPhone); } catch { throw new HttpError(400, "Enter the caller's 10-digit Nepali mobile number."); }
  const callId = clean(body.callId, 100).replace(/[^\w:.-]/g, "");
  if (!callId) throw new HttpError(400, "A unique call ID is required.");
  const out = await callAgent.handleCallTurn({ transcript: clean(body.transcript, 400), state: body.state || null, lang: clean(body.lang, 5) },
    callDeps(await placeDatabase()));
  if (out.action === "handoff") console.warn("[call-booking] hand over to a person:", out.reason || "unknown");
  if (out.action !== "book") return { ok: true, ...out };
  return { ok: true, ...(await bookCall(out, { callId, callerPhone })) };
});

/** POST /api/voice/call-turn: the same conversation for a telephony provider (VoIPBin, Asterisk) that does its
 * own speech recognition. Bearer VOICE_BOOKING_WEBHOOK_SECRET; the state travels sealed in sessionToken.
 * The provider sets callerVerified only after it has checked the caller's number (for example by OTP). */
route("POST", "/api/voice/call-turn", async ({ req, body }) => {
  if (!hasVoiceToken(req)) throw new HttpError(401, "Voice assistant is not authorised.");
  let callerPhone;
  try { callerPhone = sms.normalizeNepalPhone(body.callerPhone); } catch { throw new HttpError(400, "A valid Nepali caller number is required."); }
  const callId = clean(body.callId, 100).replace(/[^\w:.-]/g, "");
  if (!callId) throw new HttpError(400, "A unique call ID is required.");
  let sealed = null;
  try { sealed = body.sessionToken ? voiceAgent.openState(body.sessionToken) : null; } catch { throw new HttpError(400, "Call session expired. Start the call again."); }
  if (sealed && (sealed.callId !== callId || sealed.callerPhone !== callerPhone)) throw new HttpError(400, "Call session does not match this call.");
  const out = await callAgent.handleCallTurn({ transcript: clean(body.transcript, 400), state: sealed ? sealed.call : null, lang: clean(body.lang, 5) },
    callDeps(await placeDatabase()));
  const seal = state => voiceAgent.sealState({ version: 1, expiresAt: Date.now() + 15 * 60 * 1000, callId, callerPhone, call: state });
  if (out.action === "handoff") console.warn("[call-booking] hand over to a person:", out.reason || "unknown");
  if (out.action === "book" && body.callerVerified !== true) {
    return { ok: true, action: "verify", say: "", verificationRequired: true, sessionToken: seal({ ...out.state, stage: "confirm" }) };
  }
  const result = out.action === "book" ? await bookCall(out, { callId, callerPhone }) : out;
  const { state, ...rest } = result;
  return { ok: true, ...rest, sessionToken: ["listen", "confirm"].includes(result.action) ? seal(state) : null };
});

/** POST /api/voice/phone/:provider: a real GoRide phone number. The phone company answers the call and posts each
 * step here; GoRide replies with TwiML (speak, listen, keypad, hang up). See lib/phone-line.js and docs/PHONE_LINE.md. */
async function handlePhoneLine(req, res, provider) {
  const xmlReply = (status, type, body) => {
    res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
    res.end(body);
  };
  try {
    if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST." });
    const origin = clean(process.env.VOICE_PUBLIC_ORIGIN || process.env.GORIDE_PUBLIC_ORIGIN, 300).replace(/\/+$/, "");
    if (!/^https:\/\/[^/]+$/.test(origin)) return sendJson(res, 503, { error: "Set VOICE_PUBLIC_ORIGIN to this site's https address." });
    const rawBody = await readRawBody(req, 64 * 1024);
    const params = Object.fromEntries(new URLSearchParams(rawBody));
    const out = await phoneLine.handlePhoneWebhook({ provider, url: origin + req.url, headers: req.headers, params, rawBody, now: Date.now() }, {
      env: process.env,
      normalizePhone: sms.normalizeNepalPhone,
      turn: async (transcript, state, lang) => callAgent.handleCallTurn({ transcript, state, lang }, callDeps(await placeDatabase())),
      book: (agreed, caller) => bookCall(agreed, caller),
      seal: state => voiceAgent.sealState(state),
      open: token => voiceAgent.openState(token),
      sendCode: (phone, code, callId) => sms.sendOtp({ to: phone, code, purpose: "GoRide phone booking verification",
        idempotencyKey: "goride-phone-line-otp:" + callId + ":" + crypto.randomBytes(6).toString("hex") }),
      codeLimited: phone => overLimit(db, "phone-line-otp:" + phone, 3, 600),
      log: (event, detail) => console.warn("[phone-line]", event, JSON.stringify(detail))
    });
    return xmlReply(out.status, out.type, out.body);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error("phone line failed:", err.message);
    return sendJson(res, status, { error: status === 500 ? "Something went wrong on the server." : err.message });
  }
}

/** True when the request carries the team phone's upload secret as a bearer token. */
function hasUploadSecret(req) {
  const expected = String(process.env.VOICE_RECORDING_UPLOAD_SECRET || "");
  const supplied = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  return expected.length >= 32 && supplied.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}

let ringTableReady = false;
/** /api/voice/ring. POST (team phone, upload secret): the phone just answered a call. GET (anyone): when that last
 * happened, so /greeting.html can play the greeting next to the phone. Only a time is stored, nothing about the caller. */
async function handleRing(req, res) {
  try {
    if (!ringTableReady) {
      await db.query("create table if not exists voice_ring (id int primary key, at timestamptz not null)");
      ringTableReady = true;
    }
    if (req.method === "POST") {
      if (!hasUploadSecret(req)) return sendJson(res, 401, { error: "Not authorised." });
      const r = await db.query("insert into voice_ring (id, at) values (1, now()) on conflict (id) do update set at = now() returning at");
      return sendJson(res, 200, { ok: true, at: r.rows[0].at });
    }
    if (req.method !== "GET") return sendJson(res, 405, { error: "Use GET or POST." });
    const r = await db.query("select at, now() as now from voice_ring where id = 1");
    res.setHeader("Cache-Control", "no-store");
    return sendJson(res, 200, { at: r.rows[0]?.at || null, now: r.rows[0]?.now || new Date() });
  } catch (err) {
    console.error("voice ring failed:", err.code || err.message);
    return sendJson(res, 500, { error: "Something went wrong on the server." });
  }
}

/** POST /api/voice/recordings: one recorded call from the team phone. Bearer VOICE_RECORDING_UPLOAD_SECRET.
 * Gemini turns it into text, the place AI finds the trip; booked when sure, otherwise the rider gets an SMS.
 * The audio is never stored. 200 tells the phone to delete its copy; 429 and 503 tell it to try again later. */
async function handleCallRecording(req, res) {
  try {
    if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST." });
    const expected = String(process.env.VOICE_RECORDING_UPLOAD_SECRET || "");
    const supplied = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (expected.length < 32 || supplied.length !== expected.length ||
        !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
      console.warn("[call-recording] refused: wrong or missing upload secret");
      return sendJson(res, 401, { error: "Recording upload is not authorised." });
    }
    const raw = await readRawBuffer(req, callRecording.MAX_UPLOAD_BYTES + 64 * 1024);
    let upload;
    try {
      upload = callRecording.readUpload({ contentType: req.headers["content-type"], body: raw, query: new URL(req.url, "http://localhost").searchParams });
    } catch (error) {
      console.warn("[call-recording] refused:", error.code || "BAD_UPLOAD", req.headers["content-type"] || "no content type", raw.length + " bytes");
      return sendJson(res, error.status || 400, { error: error.message });
    }
    const out = await callRecording.handleRecording(upload, {
      normalizePhone: sms.normalizeNepalPhone,
      // A whole recorded call is longer than one call-desk turn, so give Gemini more time.
      transcribe: clip => callStt.transcribe({ ...clip, timeoutMs: 45000, maxChars: 600, model: geminiModels.recordingModel(), places: callVocabulary.placeVocabulary() }),
      firstTurn: async (transcript, lang) => callAgent.handleCallTurn({ transcript, state: null, lang }, callDeps(await placeDatabase())),
      book: (agreed, caller) => bookCall(agreed, caller),
      sendSms: message => sms.sendSms(message),
      alertAdmin: text => bookingAlerts.alertAdmin({ text, key: "rec:" + upload.id,
        maskedText: text.replace(/\b9\d{9}\b/g, phone => bookingAlerts.maskPhone(phone)) }, { env: process.env, sendSms: sms.sendSms }),
      log: (event, detail) => console.warn("[call-recording]", event, JSON.stringify(detail))
    });
    return sendJson(res, out.status, out.body);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error("call recording failed:", err.message);
    return sendJson(res, status, { error: status === 500 ? "Something went wrong on the server." : err.message });
  }
}

function readRawBuffer(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", chunk => {
      size += chunk.length;
      if (size > max) {
        reject(new HttpError(413, "The recording is too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function readRawBody(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", chunk => {
      size += chunk.length;
      if (size > max) {
        reject(new HttpError(413, "Request body is too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** POST /api/calls/preview: the call conversation for the demo page. Books nothing, needs no sign-in. */
async function handleCallPreview(req, res) {
  try {
    if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST." });
    if (understandLimited(req)) {
      res.setHeader("Retry-After", "60");
      return sendJson(res, 429, { error: "Too many lookups. Please try again shortly." });
    }
    const body = await readBody(req);
    const llm = body.llm === false || modelLimited(req) ? false : undefined;
    const out = await callAgent.handleCallTurn({ transcript: clean(body.transcript, 400), state: body.state || null, lang: clean(body.lang, 5) },
      callDeps(await placeDatabase(), llm));
    if (out.action === "book") {
      return sendJson(res, 200, { ok: true, preview: true, ...out, action: "booked", rideId: "R-preview", say: callAgent.bookedSay(out.state, { rideId: "R-preview", fare: out.booking.fare }) });
    }
    return sendJson(res, 200, { ok: true, preview: true, ...out });
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error("call preview failed:", err.message);
    return sendJson(res, status, { error: status === 500 ? "Something went wrong on the server." : err.message });
  }
}

/** POST /api/calls/transcribe: { audio (base64), mimeType, lang } -> { transcript } with Gemini.
 * 503 when GEMINI_API_KEY is missing and 429 when its free tier is busy: the page then uses the browser's own
 * speech recognition. Shares the model rate limit with the place AI. */
async function handleCallTranscribe(req, res) {
  try {
    if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST." });
    if (!process.env.GEMINI_API_KEY) return sendJson(res, 503, { error: "Gemini speech to text is not configured.", fallback: "browser" });
    if (modelLimited(req)) {
      res.setHeader("Retry-After", "60");
      return sendJson(res, 429, { error: "Too many recordings. Please try again shortly.", fallback: "browser" });
    }
    const body = await readBody(req);
    const out = await callStt.transcribe({ audio: body.audio, mimeType: body.mimeType, lang: clean(body.lang, 5) });
    return sendJson(res, 200, { ok: true, transcript: out.transcript });
  } catch (err) {
    if (["BAD_AUDIO", "AUDIO_TOO_LARGE"].includes(err.code)) return sendJson(res, 400, { error: err.message });
    if (err.code === "STT_BUSY") return sendJson(res, 429, { error: err.message, fallback: "browser" });
    if (["STT_UNAVAILABLE", "STT_NOT_CONFIGURED"].includes(err.code)) return sendJson(res, 503, { error: err.message, fallback: "browser" });
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error("call transcribe failed:", err.message);
    return sendJson(res, status, { error: status === 500 ? "Something went wrong on the server." : err.message });
  }
}

/* ------------------------ Call booking with Gemini Live ------------------------ */

/** deps for lib/call-live.js: the place AI, the fare, and exact GoRide place names read out as options. */
async function liveDeps(llm) {
  const base = callDeps(await placeDatabase(), llm);
  const index = await placeIndex();
  const norm = t => String(t || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return {
    ...base,
    exact: text => {
      const hit = places.resolve(text, index);
      return hit && hit.confidence === 1 && norm(hit.place.name) === norm(text) ? hit.place : null;
    }
  };
}

const liveTokenHits = new Map();
/** POST /api/calls/live/token: a one-use Gemini Live token for the call page (same site only, 3 a minute). */
async function handleLiveToken(req, res) {
  try {
    if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST." });
    if (!isTrustedWrite(req)) return sendJson(res, 403, { error: "Cross-site request rejected." });
    if (!process.env.GEMINI_API_KEY) return sendJson(res, 503, { error: "Gemini Live is not configured.", fallback: "steps" });
    if (placeRateExceeded(liveTokenHits, req, 3)) {
      res.setHeader("Retry-After", "60");
      return sendJson(res, 429, { error: "Too many Live calls. Please try again shortly.", fallback: "steps" });
    }
    const body = await readBody(req);
    const lang = ["ne", "mai", "en"].includes(body.lang) ? body.lang : "ne";
    const out = await callLive.createLiveToken();
    return sendJson(res, 200, { ok: true, ...out, systemInstruction: callLive.systemInstruction(lang), tools: callLive.TOOLS });
  } catch (err) {
    if (err.code === "LIVE_BUSY") return sendJson(res, 429, { error: err.message, fallback: "steps" });
    if (["LIVE_UNAVAILABLE", "LIVE_NOT_CONFIGURED"].includes(err.code)) return sendJson(res, 503, { error: err.message, fallback: "steps" });
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error("live token failed:", err.message);
    return sendJson(res, status, { error: status === 500 ? "Something went wrong on the server." : err.message });
  }
}

/** POST /api/calls/live/quote: Gemini's quote_trip tool. Finds both places and the fare; books nothing. */
async function handleLiveQuote(req, res) {
  try {
    if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST." });
    if (understandLimited(req)) {
      res.setHeader("Retry-After", "60");
      return sendJson(res, 429, { error: "Too many lookups. Please try again shortly." });
    }
    const body = await readBody(req);
    const llm = modelLimited(req) ? false : undefined;
    return sendJson(res, 200, await callLive.quoteTrip(body, await liveDeps(llm)));
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error("live quote failed:", err.message);
    return sendJson(res, status, { error: status === 500 ? "Something went wrong on the server." : err.message });
  }
}

/** POST /api/admin/calls/live-book: Gemini's book_ride tool on the live call desk. Refused unless the caller's
 * own last words (Gemini's transcription) are a clear yes and both places are still sure. */
route("POST", "/api/admin/calls/live-book", async ({ body, user }) => {
  if (user.role !== "admin") throw new HttpError(403, "Only an admin can run the call desk.");
  let callerPhone;
  try { callerPhone = sms.normalizeNepalPhone(body.callerPhone); } catch { throw new HttpError(400, "Enter the caller's 10-digit Nepali mobile number."); }
  const callId = clean(body.callId, 100).replace(/[^\w:.-]/g, "");
  if (!callId) throw new HttpError(400, "A unique call ID is required.");
  const check = await callLive.checkBooking(body, clean(body.lastCallerWords, 400), await liveDeps());
  if (!check.ok) return { ok: false, reason: check.reason };
  try {
    const ride = await createPhoneBooking({
      callId: "live:" + callId, callerPhone, callerName: "Phone caller", callerVerified: true,
      pickup: check.pickup, destination: check.destination, pickupPhrase: check.pickupPhrase, vehicle: check.vehicle, payment: "Cash"
    });
    return { ok: true, rideId: ride.rideId, fare: ride.fare, pickup: ride.pickup, destination: ride.destination, vehicle: ride.vehicle };
  } catch (error) {
    if (error instanceof HttpError && [409, 422].includes(error.status)) {
      console.warn("[call-booking] live booking refused:", error.status);
      return { ok: false, reason: error.status === 409 ? "active_ride" : "not_bookable" };
    }
    throw error;
  }
});

function hasVoiceToken(req) {
  const expected = String(process.env.VOICE_BOOKING_WEBHOOK_SECRET || "");
  const supplied = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  return Boolean(expected) && suppliedBytes.length === expectedBytes.length &&
    crypto.timingSafeEqual(suppliedBytes, expectedBytes);
}

/** POST /api/places/learn: the call system (or an operator tool) teaches a phrase -> point. */
async function handlePlaceLearn(req, res) {
  try {
    if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST." });
    if (!hasVoiceToken(req)) throw new HttpError(401, "Place learning needs the voice service token.");
    const body = await readBody(req);
    const phrase = clean(body.phrase, 300);
    const lat = Number(body.lat);
    const lng = Number(body.lng);
    if (!phrase) throw new HttpError(400, "Send the rider's phrase.");
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 26.3 || lat > 26.7 || lng < 87.1 || lng > 87.5) {
      throw new HttpError(400, "lat and lng must be a point in or near Biratnagar.");
    }
    const rideId = body.rideId == null || body.rideId === "" ? null : clean(body.rideId, 40);
    const placeDb = await placeDatabase();
    if (!placeDb) throw new HttpError(503, "The place database is not available right now.");
    let id;
    try {
      id = await placeRag.learnManual(placeDb, { phrase, lat, lng, rideId });
    } catch (error) {
      if (error.code === "23503") throw new HttpError(400, "rideId does not match a ride.");
      throw error;
    }
    if (id === null) return sendJson(res, 200, { ok: true, id: null, saved: false, reason: "Nothing to learn from this phrase, it was already learned for this ride, or the place tables are not set up." });
    return sendJson(res, 200, { ok: true, id, saved: true });
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error("place learning failed:", err.message);
    return sendJson(res, status, { error: status === 500 ? "Something went wrong on the server." : err.message });
  }
}

// Biratnagar knowledge base (OpenStreetMap + hand-made aliases), built once per instance.
// Order decides which coordinate wins when a name exists twice: places verified on
// OpenStreetMap first, then place_aliases rows, then hand estimates. (The seeded
// "Birat Medical College" row is about 9.6 km from the mapped hospital.)
let knowledgeRows = null;
function placeKnowledgeRows() {
  if (!knowledgeRows) knowledgeRows = placeAi.placeIndexRows();
  return knowledgeRows;
}

async function placeIndex() {
  let rows = [];
  try {
    rows = (await db.query(
      "select alias, place_name, area, lat, lng, kind from place_aliases order by id"
    )).rows;
  } catch {
    // Migration 020 not applied yet: stay usable with the knowledge base alone.
  }
  const knowledge = placeKnowledgeRows();
  return places.createPlaceIndex(knowledge.filter(row => row.verified).concat(rows, knowledge.filter(row => !row.verified)));
}

// 2. Pickup-point assistant: alias lookup, suggestions and geographic snapping.
route("GET", "/api/places/suggest", async ({ req }) => {
  const url = new URL(req.url, "http://localhost");
  const index = await placeIndex();
  return { places: places.suggest(url.searchParams.get("q") || "", index, 6) };
});

route("POST", "/api/places/resolve", async ({ body }) => {
  const index = await placeIndex();
  const trip = places.resolveTrip(body.pickup, body.destination, index);
  return {
    pickup: trip.pickup ? { ...trip.pickup.place, confidence: trip.pickup.confidence } : null,
    destination: trip.destination ? { ...trip.destination.place, confidence: trip.destination.confidence } : null,
    distanceKm: trip.distanceKm,
    problems: trip.problems
  };
});

// 4. ETA prediction.
route("POST", "/api/eta", async ({ body }) => {
  const index = await placeIndex();
  const trip = places.resolveTrip(body.pickup, body.destination, index);
  const distanceKm = Number.isFinite(Number(body.distanceKm))
    ? Number(body.distanceKm)
    : trip.distanceKm;
  const samples = await db.query(
    `select vehicle, pickup, destination,
            extract(epoch from (completed_at - started_at)) / 60 as duration_min
       from rides
      where status = 'completed' and started_at is not null and completed_at is not null
      order by completed_at desc limit 200`
  );
  const model = eta.fitModel(
    samples.rows
      .map(row => {
        const ends = places.resolveTrip(row.pickup, row.destination, index);
        return { vehicle: row.vehicle, distanceKm: ends.distanceKm, durationMin: Number(row.duration_min) };
      })
      .filter(row => row.distanceKm)
  );
  return {
    distanceKm,
    ...eta.predict(
      {
        distanceKm,
        vehicle: body.vehicle,
        hourOfDay: Number.isFinite(Number(body.hourOfDay)) ? Number(body.hourOfDay) : new Date().getHours()
      },
      model
    ),
    model: { speeds: model.speeds, samples: model.samples }
  };
});

// 1. Booking assistant: deterministic draft, optional local-model reply.
route("POST", "/api/assistant/booking", async ({ body, user }) => {
  if (user.role === "admin") throw new HttpError(403, "The booking assistant is for passengers and drivers.");
  const index = await placeIndex();
  const parsed = bookingAssistant.parseBooking(clean(body.question, 500), index, { context: body.context && typeof body.context === "object" ? body.context : null });
  const reply = await bookingAssistant.replyWithModel({ ...parsed, question: clean(body.question, 500) }, prompt =>
    localLlm.complete(prompt)
  );
  return {
    intent: parsed.intent,
    draft: parsed.draft,
    missing: parsed.missing,
    reply: reply.reply,
    replySource: reply.replySource || "rules"
  };
});

// 9. Support assistant: local retrieval, optional local-model rewrite.
route("POST", "/api/support/answer", async ({ body, user }) => {
  const question = clean(body.question, 400);
  const answer = supportRag.answer(question, user.role);
  const rewritten = answer.sources.length
    ? await localLlm.complete({
        system: "You are GoRide support. Rewrite the given help answer in two short sentences. Do not invent policy.",
        prompt: `Question: ${question}\nHelp answer: ${answer.text}`
      })
    : null;
  return { ...answer, text: rewritten || answer.text, replySource: rewritten ? "local_model" : "rules" };
});

// 3. Driver matching: ranked candidates for one ride (admin console).
route("GET", "/api/admin/rides/:id/candidates", async ({ params, user }) => {
  if (user.role !== "admin") throw new HttpError(403, "Only an admin can view driver candidates.");
  const ride = await db.query(
    "select id, vehicle, pickup, destination, pickup_lat, pickup_lng, requested_female_driver, status from rides where id = $1",
    [params.id]
  );
  if (!ride.rowCount) throw new HttpError(404, "Ride not found.");
  const row = ride.rows[0];
  const index = await placeIndex();
  const resolved = places.resolve(row.pickup, index);
  const drivers = await db.query(
    `select l.phone, l.name, l.lat, l.lng, a.vehicle, a.gender,
            coalesce(s.online, false) as online,
            exists (select 1 from driver_applications a
                     where a.phone = l.phone and a.status = 'approved') as approved,
            (select count(*)::int from rides r
              where r.driver_phone = l.phone and r.status in ('accepted', 'arrived', 'in_progress')) as active_rides,
            (select round(avg(r.rating)::numeric, 2) from rides r
              where r.driver_phone = l.phone and r.status = 'completed' and r.rating is not null) as average_rating,
            (select count(*)::int from rides r where r.driver_phone = l.phone and r.status = 'completed' and r.rating is not null) as rating_count,
            (select count(*)::int from rides r where r.driver_phone = l.phone and r.status = 'completed') as completed_trips,
            (select count(*)::int from rides r where r.driver_phone = l.phone and r.status in ('completed', 'cancelled', 'accepted', 'arrived', 'in_progress')) as assigned_trips,
            extract(epoch from (now() - l.updated_at)) / 60 as last_seen_min
       from driver_locations l
       left join driver_status s on s.phone = l.phone
       left join lateral (
         select a.vehicle, a.gender from driver_applications a
          where a.phone = l.phone and a.status = 'approved'
          order by a.updated_at desc limit 1
       ) a on true
      where l.role = 'driver'`
  );
  const candidates = matching.rankCandidates(
    {
      vehicle: row.vehicle,
      pickupLat: row.pickup_lat ?? resolved?.place.lat ?? null,
      pickupLng: row.pickup_lng ?? resolved?.place.lng ?? null,
      requestedFemaleDriver: Boolean(row.requested_female_driver)
    },
    drivers.rows.map(driver => ({
      phone: driver.phone,
      name: driver.name,
      vehicle: driver.vehicle,
      gender: driver.gender || null,
      female: driver.gender === "female",
      lat: Number(driver.lat),
      lng: Number(driver.lng),
      online: driver.online,
      approved: driver.approved,
      activeRides: driver.active_rides,
      rating: driver.average_rating == null ? 4 : Number(driver.average_rating),
      ratingCount: Number(driver.rating_count || 0),
      completedTrips: Number(driver.completed_trips || 0),
      assignedTrips: Number(driver.assigned_trips || 0),
      lastSeenMin: Number(driver.last_seen_min)
    }))
  );
  return {
    rideId: row.id,
    status: row.status,
    candidates: candidates.slice(0, 10),
    note: row.requested_female_driver
      ? "A female driver was requested; matching now prioritises approved drivers whose profile gender is female."
      : undefined
  };
});

// 3b. Driver assignment/dispatch: persist an admin assignment to a ranked driver.
route("POST", "/api/admin/rides/:id/assign", async ({ params, body, user }) => {
  if (user.role !== "admin") throw new HttpError(403, "Only an admin can assign a ride.");
  const rideId = clean(params.id, 80);
  const rideResult = await db.query(
    "select id, status, driver_phone, vehicle, pickup, destination, pickup_lat, pickup_lng, requested_female_driver from rides where id = $1",
    [rideId]
  );
  if (!rideResult.rowCount) throw new HttpError(404, "Ride not found.");
  const ride = rideResult.rows[0];
  if (ride.status !== "searching") throw new HttpError(409, "Only searching rides can be assigned.");

  const index = await placeIndex();
  const resolved = places.resolve(ride.pickup, index);
  const drivers = await db.query(
    `select l.phone, l.name, l.lat, l.lng, a.vehicle, a.gender,
            coalesce(s.online, false) as online,
            exists (select 1 from driver_applications a
                     where a.phone = l.phone and a.status = 'approved') as approved,
            (select count(*)::int from rides r
              where r.driver_phone = l.phone and r.status in ('accepted', 'arrived', 'in_progress')) as active_rides,
            (select round(avg(r.rating)::numeric, 2) from rides r
              where r.driver_phone = l.phone and r.status = 'completed' and r.rating is not null) as average_rating,
            (select count(*)::int from rides r where r.driver_phone = l.phone and r.status = 'completed' and r.rating is not null) as rating_count,
            (select count(*)::int from rides r where r.driver_phone = l.phone and r.status = 'completed') as completed_trips,
            (select count(*)::int from rides r where r.driver_phone = l.phone and r.status in ('completed', 'cancelled', 'accepted', 'arrived', 'in_progress')) as assigned_trips,
            extract(epoch from (now() - l.updated_at)) / 60 as last_seen_min
       from driver_locations l
       left join driver_status s on s.phone = l.phone
       left join lateral (
         select a.vehicle, a.gender from driver_applications a
          where a.phone = l.phone and a.status = 'approved'
          order by a.updated_at desc limit 1
       ) a on true
      where l.role = 'driver'`
  );
  const candidates = matching.rankCandidates(
    {
      vehicle: ride.vehicle,
      pickupLat: ride.pickup_lat ?? resolved?.place.lat ?? null,
      pickupLng: ride.pickup_lng ?? resolved?.place.lng ?? null,
      requestedFemaleDriver: Boolean(ride.requested_female_driver)
    },
    drivers.rows.map(driver => ({
      phone: driver.phone,
      name: driver.name,
      vehicle: driver.vehicle,
      gender: driver.gender || null,
      female: driver.gender === "female",
      lat: Number(driver.lat),
      lng: Number(driver.lng),
      online: driver.online,
      approved: driver.approved,
      activeRides: driver.active_rides,
      rating: driver.average_rating == null ? 4 : Number(driver.average_rating),
      ratingCount: Number(driver.rating_count || 0),
      completedTrips: Number(driver.completed_trips || 0),
      assignedTrips: Number(driver.assigned_trips || 0),
      lastSeenMin: Number(driver.last_seen_min)
    }))
  );

  const requested = clean(body?.driverPhone, 40);
  const chosen = requested
    ? candidates.find(candidate => candidate.phone === requested)
    : candidates[0];
  if (!chosen) throw new HttpError(409, "No eligible driver is available for this ride.");
  if (requested && !chosen) throw new HttpError(409, "The selected driver is not an eligible candidate for this ride.");

  const beforeState = { status: ride.status };
  const updated = await db.query(
    `update rides
        set status = 'accepted', driver_phone = $2, accepted_at = now()
      where id = $1 and status = 'searching'
      returning *`,
    [ride.id, chosen.phone]
  );
  if (!updated.rowCount) throw new HttpError(409, "This ride is no longer available for assignment.");

  await db.query(
    `insert into admin_action_log (actor_user_id, actor_label, action, target_table, target_id, before_state, after_state)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)`,
    [user.id ?? null, user.name || "Admin", "assign_ride", "rides", ride.id, JSON.stringify(beforeState), JSON.stringify({ status: "accepted" })]
  ).catch(() => {});

  return {
    rideId: ride.id,
    status: "accepted",
    driverPhone: chosen.phone,
    candidate: chosen,
    ride: mapRide(updated.rows[0], user)
  };
});

// 5. Demand forecasting (drivers see it in their app, admins in the console).
async function demandReport() {
  const rows = await db.query(
    "select pickup, created_at from rides where created_at > now() - interval '7 days' order by created_at"
  );
  const buckets = demand.bucketRides(
    rows.rows.map(row => ({ area: String(row.pickup || "unknown").toLowerCase(), created_at: row.created_at }))
  );
  return demand.forecastDemand(buckets, { horizon: 3 });
}

route("GET", "/api/insights/demand", async ({ user }) => {
  if (user.role !== "driver") throw new HttpError(403, "Only drivers can view demand in their app.");
  return demandReport();
});

route("GET", "/api/admin/insights/demand", async () => demandReport());

// 5b. Driver hotspot assistant: local RAG over ride history + Gemini (lib/driver-rag.js, docs/DRIVER_HOTSPOTS.md).
const RIDE_POINT_COLUMNS = "id, pickup, destination, pickup_lat, pickup_lng, destination_lat, destination_lng, vehicle, status, created_at";

async function hotspotSuggestions({ phone = "", lat, lng, vehicle, lang, includeRideIds = false }) {
  const [history, open, drivers] = await Promise.all([
    db.query(`select ${RIDE_POINT_COLUMNS} from rides
               where created_at > now() - interval '28 days' order by created_at desc limit 5000`),
    db.query(`select ${RIDE_POINT_COLUMNS} from rides
               where status = 'searching' and created_at > now() - interval '20 minutes'`),
    // Other available drivers: positions only, used as counts near each area.
    db.query(
      `select l.lat, l.lng
         from driver_locations l
         join driver_status s on s.phone = l.phone and s.online
         join driver_applications a on a.phone = l.phone and a.status = 'approved'
        where l.role = 'driver' and l.phone <> $1 and l.updated_at > now() - interval '2 minutes'
          and not exists (select 1 from rides active where active.driver_phone = l.phone
                           and active.status in ('accepted', 'arrived', 'in_progress'))`,
      [phone]
    )
  ]);
  return driverRag.suggest({
    rides: history.rows, open: open.rows,
    drivers: drivers.rows.map(row => ({ lat: Number(row.lat), lng: Number(row.lng) })),
    driver: { lat, lng, vehicle }, lang, includeRideIds
  });
}

function hotspotPoint(url) {
  const lat = Number(url.searchParams.get("lat"));
  const lng = Number(url.searchParams.get("lng"));
  const given = url.searchParams.has("lat") && url.searchParams.has("lng");
  if (!given) return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    throw new HttpError(400, "lat and lng must be valid coordinates.");
  }
  return { lat, lng };
}

route("GET", "/api/driver/hotspots", async ({ user, req }) => {
  if (user.role !== "driver") throw new HttpError(403, "Only drivers can view hotspot suggestions.");
  const url = new URL(req.url, "http://localhost");
  const [saved, application] = await Promise.all([
    db.query(
      "select lat, lng from driver_locations where phone = $1 and role = 'driver' and updated_at > now() - interval '10 minutes'",
      [user.phone]
    ),
    db.query("select vehicle from driver_applications where phone = $1", [user.phone])
  ]);
  // The driver's own browser position wins over the last shared one.
  const point = hotspotPoint(url) || (saved.rows[0] ? { lat: Number(saved.rows[0].lat), lng: Number(saved.rows[0].lng) } : {});
  return hotspotSuggestions({
    phone: user.phone, ...point,
    vehicle: application.rows[0]?.vehicle || "Auto / E-rickshaw",
    lang: url.searchParams.get("lang")
  });
});

// 5c. Rider routines: offer a shared ride shortly before a rider's usual trip (lib/rider-routines.js).
route("GET", "/api/rider/routine-offer", async ({ user }) => {
  if (!["passenger", "driver"].includes(user.role)) throw new HttpError(403, "Routine suggestions are for riders.");
  const [own, open, heading, drivers] = await Promise.all([
    // Only this rider's own trips are used to find their routines.
    db.query(`select ${RIDE_POINT_COLUMNS} from rides
               where passenger_phone = $1 and created_at > now() - interval '56 days'
               order by created_at desc limit 500`, [user.phone]),
    db.query(`select pickup_lat, pickup_lng, destination_lat, destination_lng, vehicle, status from rides
               where status = 'searching' and created_at > now() - interval '20 minutes'
                 and passenger_phone is distinct from $1`, [user.phone]),
    // Trips with a driver on the way or on board: where they are going and where the driver is now.
    db.query(
      `select r.destination_lat, r.destination_lng, r.vehicle, l.lat as driver_lat, l.lng as driver_lng
         from rides r
         join driver_locations l on l.phone = r.driver_phone and l.role = 'driver' and l.updated_at > now() - interval '2 minutes'
        where r.status in ('accepted', 'arrived', 'in_progress') and r.passenger_phone is distinct from $1`,
      [user.phone]
    ),
    db.query(
      `select l.lat, l.lng
         from driver_locations l
         join driver_status s on s.phone = l.phone and s.online
         join driver_applications a on a.phone = l.phone and a.status = 'approved'
        where l.role = 'driver' and l.phone <> $1 and l.updated_at > now() - interval '2 minutes'`,
      [user.phone]
    )
  ]);
  const recentRide = own.rows.some(ride => Date.now() - new Date(ride.created_at).getTime() < 60 * 60000);
  return riderRoutines.riderOffer({
    rides: own.rows, open: open.rows, heading: heading.rows,
    drivers: drivers.rows.map(row => ({ lat: Number(row.lat), lng: Number(row.lng) })),
    recentRide
  });
});

route("GET", "/api/admin/hotspots", async ({ req }) => {
  const url = new URL(req.url, "http://localhost");
  const vehicle = ["Bike", "Car", "Auto / E-rickshaw"].includes(url.searchParams.get("vehicle")) ? url.searchParams.get("vehicle") : "Auto / E-rickshaw";
  return hotspotSuggestions({ ...(hotspotPoint(url) || {}), vehicle, lang: url.searchParams.get("lang"), includeRideIds: true });
});

// 8. Driver earnings coach.
route("GET", "/api/insights/earnings", async ({ user }) => {
  if (user.role !== "driver") throw new HttpError(403, "Only drivers can view the earnings coach.");
  const rows = await db.query(
    `select fare, driver_earning, completed_at, pickup
       from rides
      where driver_phone = $1 and status = 'completed' and completed_at > now() - interval '30 days'
      order by completed_at`,
    [user.phone]
  );
  return earningsCoach.coachEarnings(
    rows.rows.map(row => ({
      driver_earning: row.driver_earning,
      fare: row.fare,
      completed_at: row.completed_at,
      pickup_area: row.pickup
    })),
    { days: 7 }
  );
});

// 10. Document checker for driver applications.
route("POST", "/api/applications/validate", async ({ body, user }) => {
  if (!["driver", "admin"].includes(user.role)) throw new HttpError(403, "Only drivers and admins can validate documents.");
  let ocr = body.ocrText ? { text: clean(body.ocrText, 2000), confidence: Number(body.ocrConfidence) || 0 } : null;
  if (!ocr && body.documentImage) {
    const extracted = await localOcr.extract(body.documentImage);
    if (extracted) ocr = extracted;
  }
  return documents.checkApplication(
    {
      name: body.name ?? user.name,
      phone: body.phone ?? user.phone,
      license: body.license,
      vehicle: body.vehicle,
      vehicleNumber: body.vehicleNumber,
      vehicleModel: body.vehicleModel,
      vehicleColor: body.vehicleColor,
      qrImage: body.qrImage,
      subscriptionPlan: body.subscriptionPlan
    },
    { ocr }
  );
});

// 6. Safety monitoring: run the GPS rules over an active ride and store events.
route("POST", "/api/admin/safety/scan", async ({ body, user }) => {
  if (user.role !== "admin") throw new HttpError(403, "Only an admin can run a safety scan.");
  const ride = await db.query(
    "select id, status, driver_phone, pickup, destination from rides where id = $1",
    [clean(body.rideId, 80)]
  );
  if (!ride.rowCount) throw new HttpError(404, "Ride not found.");
  const row = ride.rows[0];
  const index = await placeIndex();
  const pings = Array.isArray(body.pings)
    ? body.pings.slice(0, 200).map(ping => ({
        lat: Number(ping.lat),
        lng: Number(ping.lng),
        speedKmh: Number(ping.speedKmh) || 0,
        at: ping.at
      }))
    : (await db.query("select lat, lng, updated_at as at from driver_locations where phone = $1", [row.driver_phone])).rows;
  const trip = {
    status: row.status,
    pickup: places.resolve(row.pickup, index)?.place || null,
    destination: places.resolve(row.destination, index)?.place || null
  };
  const events = safetyMonitor.detectAnomalies(trip, pings);
  for (const event of events) {
    await db.query(
      `insert into safety_events (ride_id, driver_phone, kind, severity, detail)
       values ($1, $2, $3, $4, $5::jsonb)`,
      [row.id, row.driver_phone, event.kind, event.severity, JSON.stringify(event.detail)]
    );
  }
  return { rideId: row.id, events };
});

// 7. Fraud detection: recent safety events plus a scored driver watchlist.
route("GET", "/api/admin/risk", async ({ user }) => {
  if (user.role !== "admin") throw new HttpError(403, "Only an admin can view risk signals.");
  const safetyRows = await db.query(
    `select id, ride_id, driver_phone, kind, severity, detail, acknowledged, created_at
       from safety_events order by created_at desc limit 25`
  );
  const stats = await db.query(
    `select r.driver_phone as phone,
            count(*) filter (where r.status = 'cancelled' and r.created_at > now() - interval '24 hours')::int as cancels24h,
            count(*) filter (where r.created_at > now() - interval '24 hours')::int as rides24h,
            count(*) filter (where r.status = 'completed' and coalesce(r.fare, 0) = 0)::int as zero_fare,
            count(*) filter (where r.status = 'completed' and r.started_at is not null and r.completed_at is not null and extract(epoch from (r.completed_at - r.started_at)) / 60 < 2)::int as fast_completions,
            count(*)::int as assignments,
            (select count(*)::int from ride_declines d where d.driver_phone = r.driver_phone) as declines
       from rides r
      where r.driver_phone is not null
      group by r.driver_phone`
  );
  const watchlist = stats.rows
    .map(row => ({
      phone: row.phone,
      ...fraud.detectSignals({
        cancels24h: row.cancels24h,
        rides24h: row.rides24h,
        assignments: row.assignments,
        declines: row.declines,
        completedZeroFare: row.zero_fare,
        fastCompletions: row.fast_completions
      })
    }))
    .filter(entry => entry.level !== "none")
    .sort((a, b) => b.score - a.score)
    .slice(0, 20);
  return { safetyEvents: safetyRows.rows, watchlist };
});

/* -------------------------------- server -------------------------------- */

// All paths share one Vercel function. Load the database only for API calls.
let db;
let accountLinking;
let dbInitPromise;
async function ensureDb() {
  if (!dbInitPromise) {
    db = require("./db");
    accountLinking = createAccountLinkingService({ db });
    dbInitPromise = db.init().catch(err => {
      dbInitPromise = null;
      throw err;
    });
  }
  return dbInitPromise;
}

// Called server-to-server by a telephony provider (no Origin header, no user session). Each checks its own secret.
const PHONE_PROVIDER_ROUTES = ["/api/voice/turn", "/api/voice/call-turn", "/api/voice/voipbin/otp/start", "/api/voice/voipbin/otp/booking"];
// A phone company's TwiML webhooks for a real GoRide number where the AI answers (lib/phone-line.js).
const PHONE_LINE_PATH = /^\/api\/voice\/phone\/(twilio|telnyx)$/;
// The team phone uploads recorded calls here (lib/call-recording.js), with its own bearer secret.
const RECORDING_PATH = "/api/voice/recordings";
// The team phone says "I just answered" here (same secret) so /greeting.html on a laptop plays the greeting.
const RING_PATH = "/api/voice/ring";

const requestHandler = async (req, res) => {
  // Inject security headers on every response (JSON, static, errors).
  const originalWriteHead = res.writeHead.bind(res);
  res.writeHead = (status, headers) => originalWriteHead(status, { ...SECURITY_HEADERS, ...(headers || {}) });

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  } catch {
    return sendJson(res, 400, { error: "Malformed request URL." });
  }
  if (!pathname.startsWith("/api/")) return serveStatic(req, res, pathname);
  if (pathname === "/api/places/understand") return handlePlaceUnderstand(req, res);
  if (pathname === "/api/places/learn") return handlePlaceLearn(req, res);
  if (pathname === "/api/sms/preview") return handleSmsPreview(req, res);
  if (pathname === "/api/sms/gateway") return handleSmsGateway(req, res);
  if (pathname === "/api/calls/preview") return handleCallPreview(req, res);
  if (pathname === "/api/calls/transcribe") return handleCallTranscribe(req, res);
  if (pathname === "/api/calls/live/token") return handleLiveToken(req, res);
  if (pathname === "/api/calls/live/quote") return handleLiveQuote(req, res);
  if (!["/api/voice/bookings", "/api/sms/inbound", ...PHONE_PROVIDER_ROUTES].includes(pathname) && !PHONE_LINE_PATH.test(pathname) && pathname !== RECORDING_PATH && pathname !== RING_PATH &&
      !["GET", "HEAD", "OPTIONS"].includes(req.method) && !isTrustedWrite(req)) {
    return sendJson(res, 403, { error: "Cross-site request rejected." });
  }

  try {
    await ensureDb();
    const delay = await retryAfter(db, req, pathname);
    if (delay) {
      res.setHeader("Retry-After", String(delay));
      return sendJson(res, 429, { error: "Too many attempts. Please try again later." });
    }
  } catch (error) {
    console.error("[api] Database or rate-limit initialization failed.",
      process.env.DATABASE_URL ? error.code || "DB_UNAVAILABLE" : "DATABASE_URL is not set.");
    return sendJson(res, 503, { error: "Service temporarily unavailable." });
  }

  if (PHONE_LINE_PATH.test(pathname)) return handlePhoneLine(req, res, PHONE_LINE_PATH.exec(pathname)[1]);
  if (pathname === RECORDING_PATH) return handleCallRecording(req, res);
  if (pathname === RING_PATH) return handleRing(req, res);

  // Neon Auth (email/password) is proxied as-is; see lib/neon-auth.js.
  try {
    if (pathname === "/api/auth/neon/sign-out" && req.method === "POST") {
      await adminAccess.revoke(db, req);
      res.setHeader("Set-Cookie", adminAccess.adminCookie(null));
    }
    if (await handleAuthRoute(req, res, pathname, {
      // 3 reset emails per address an hour, whoever asks.
      limitEmail: email => overLimit(db, "pwreset-email:" + email, 3, 3600)
    })) return;
  } catch (err) {
    console.error(`AUTH ${req.method} ${pathname} failed:`, err.message);
    if (!res.writableEnded) sendJson(res, 502, { error: "Neon Auth is unreachable. Please try again." });
    return;
  }

  try {
    const matched = matchRoute(req.method, pathname);
    if (!matched) return sendJson(res, 404, { error: "Unknown API route." });

    const authSession = ["/api/health", "/api/trip-status", "/api/admin/logout", "/api/voice/bookings", "/api/sms/inbound", ...PHONE_PROVIDER_ROUTES].includes(pathname) ? null : await getNeonAuthSession(req);
    const authUser = authSession?.user || null;
    const profileUser = authSession ? await currentUser(authSession) : null;
    // Check every admin profile, including on shared routes such as state and GPS.
    const applicationReviewRoute = req.method === "PATCH" && /^\/api\/applications\/[^/]+$/.test(pathname);
    const isAdminRoute = pathname.startsWith("/api/admin/") || applicationReviewRoute;
    let user = profileUser;
    if (profileUser?.role === "admin") {
      if (!await adminAccess.authorized(db, req, authSession, profileUser)) user = null;
    } else if (isAdminRoute) {
      user = null;
    }
    const publicRoutes = ["/api/health", "/api/trip-status", "/api/auth/session", "/api/auth/profile", "/api/auth/link/request", "/api/auth/link/verify",
      "/api/auth/link/email/request", "/api/auth/link/email/verify", "/api/auth/link/admin", "/api/auth/lookup",
      "/api/admin/login", "/api/admin/logout", "/api/admin/session", "/api/voice/bookings", "/api/sms/inbound", ...PHONE_PROVIDER_ROUTES];
    if (!user && !publicRoutes.includes(pathname)) {
      return sendJson(res, 401, { error: "Please sign in with your GoRide account." });
    }

    const body = ["POST", "PATCH", "PUT"].includes(req.method) ? await readBody(req) : {};
    const result = await matched.handler({ req, res, params: matched.params, body, user, authUser, authSession });
    if (result !== undefined && !res.writableEnded) sendJson(res, 200, result);
  } catch (err) {
    if (res.writableEnded) return;
    const status = err instanceof HttpError || Number.isInteger(err.status) ? err.status : 500;
    if (status === 500) console.error(`${req.method} ${pathname} failed:`, err.message);
    sendJson(res, status, { error: status === 500 ? "Something went wrong on the server." : err.message });
  }
};

function serveStatic(req, res, pathname) {
  if (pathname.includes("\u0000")) {
    res.writeHead(400, { "Content-Type": "text/plain" });
    return res.end("Bad request");
  }
  let target = pathname === "/" ? "/index.html" : pathname;
  if (pathname === "/admin" || pathname === "/admin/") target = "/admin.html";
  const filePath = path.resolve(root, "." + target);
  if (!filePath.startsWith(root + path.sep) && filePath !== path.join(root, "index.html")) {
    res.writeHead(403, { "Content-Type": "text/plain" });
    return res.end("Forbidden");
  }

  fs.stat(filePath, (statErr, stat) => {
    if (statErr || !stat.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      return res.end("Not found");
    }
    // Pages, scripts and styles revalidate on every load (cheap 304s via ETag) so a deploy is
    // picked up at once; images and icons may be cached for a day.
    const ext = path.extname(filePath);
    const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
    const cacheControl = [".svg", ".png", ".jpg", ".jpeg", ".webp", ".ico", ".gif", ".woff2"].includes(ext) ? "public, max-age=86400" : "no-cache";
    const headers = { "Content-Type": types[ext] || "application/octet-stream", "Cache-Control": cacheControl, ETag: etag };
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, headers);
      return res.end();
    }
    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        return res.end("Not found");
      }
      res.writeHead(200, headers);
      res.end(data);
    });
  });
}

// Export for Vercel serverless functions
module.exports = requestHandler;

// Local development: initialize DB and listen
if (require.main === module) {
  const server = http.createServer(requestHandler);
  ensureDb()
    .then(() => {
      server.listen(PORT, HOST, () => {
        console.log(`GoRide running at http://localhost:${PORT} (Postgres connected)`);
      });
    })
    .catch(err => {
      console.error("GoRide could not start:", err.message);
      process.exit(1);
    });
}
