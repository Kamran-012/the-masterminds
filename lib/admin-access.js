"use strict";

const crypto = require("node:crypto");

const COOKIE = "goride_admin_session";
const SESSION_SECONDS = 8 * 60 * 60;

function allowedIdentity(auth) {
  return Boolean(auth?.session?.id && auth.user?.id && auth.session.userId === auth.user.id &&
    Date.parse(auth.session.expiresAt) > Date.now() &&
    auth.user.emailVerified === true);
}

function sessionDigest(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function readToken(req) {
  const part = (req.headers.cookie || "").split(";").map(v => v.trim()).find(v => v.startsWith(COOKIE + "="));
  const value = part?.slice(COOKIE.length + 1);
  return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}

function adminCookie(token, env = process.env) {
  const secure = env.NODE_ENV === "production" ? "; Secure" : "";
  return COOKIE + "=" + (token || "") + "; HttpOnly; SameSite=Strict; Path=/; Max-Age=" + (token ? SESSION_SECONDS : 0) + secure;
}

function denied(status, message) {
  return Object.assign(new Error(message), { status });
}

// Admin login uses the normal verified Neon Auth session. An account can enter
// only when its Neon Auth user ID is linked to a users row with role = 'admin'.
async function login(db, auth) {
  if (!auth?.user) throw denied(401, "Sign in with your verified staff account.");
  if (!allowedIdentity(auth)) throw denied(403, "Sign in with a verified staff email.");
  const id = auth.user.id;
  const admin = await db.query(
    "select id, name, phone, role from users where role = 'admin' and neon_auth_user_id = $1 limit 1",
    [id]
  );
  if (!admin.rowCount) throw denied(403, "This account is not an administrator.");
  const token = crypto.randomBytes(32).toString("base64url");
  const user = admin.rows[0];
  await db.withClient(async client => {
    await client.query("begin");
    try {
      await client.query("delete from admin_grants where expires_at <= now()");
      await client.query(
        "update admin_grants set revoked_at = now() where auth_user_id = $1 and auth_session_id = $2 and revoked_at is null",
        [id, auth.session.id]
      );
      await client.query(
        `insert into admin_grants (token_hash, user_id, auth_user_id, auth_session_id, factor_step, expires_at)
         values ($1, $2, $3, $4, $5, now() + $6 * interval '1 second')`,
        [sessionDigest(token), user.id, id, auth.session.id,
          crypto.randomBytes(6).readUIntBE(0, 6), SESSION_SECONDS]
      );
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  });
  return { user, cookie: adminCookie(token) };
}

async function authorized(db, req, auth, user) {
  const token = readToken(req);
  if (!token || user?.role !== "admin" || !allowedIdentity(auth)) return false;
  const result = await db.query(
    `select 1 from admin_grants
      where token_hash = $1 and user_id = $2 and auth_user_id = $3 and auth_session_id = $4
        and revoked_at is null and expires_at > now()`,
    [sessionDigest(token), user.id, auth.user.id, auth.session.id]
  );
  return result.rowCount === 1;
}

async function revoke(db, req) {
  // Logout also works when the identity provider session is already gone.
  const token = readToken(req);
  if (token) {
    await db.query(
      "update admin_grants set revoked_at = now() where token_hash = $1 and revoked_at is null",
      [sessionDigest(token)]
    );
  }
}

module.exports = { allowedIdentity, login, authorized, revoke, adminCookie };
