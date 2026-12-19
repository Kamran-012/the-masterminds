"use strict";

const crypto = require("node:crypto");
const { overLimit } = require("./request-policy");

const COOKIE = "goride_admin_session";
const SESSION_SECONDS = 8 * 60 * 60;

function adminAuthUserIds(env = process.env) {
  return new Set((env.GORIDE_ADMIN_AUTH_USER_IDS || "").split(",").map(id => id.trim()).filter(Boolean));
}

function allowedIdentity(auth, env = process.env) {
  return Boolean(auth?.session?.id && auth.user?.id && auth.session.userId === auth.user.id &&
    Date.parse(auth.session.expiresAt) > Date.now() &&
    auth.user.emailVerified === true && adminAuthUserIds(env).has(auth.user.id));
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

async function login(db, linking, auth, body) {
  if (!auth?.user) throw denied(401, "Sign in with your verified staff account.");
  if (!allowedIdentity(auth)) throw denied(403, "Administrator access is not authorized.");
  const id = auth.user.id;
  if (await overLimit(db, "admin-login:" + id, 8, 900)) {
    throw denied(429, "Too many sign-in attempts. Please try again in 15 minutes.");
  }
  // Each grant gets its own step value so the unique (auth_user_id, factor_step)
  // index never blocks a fresh sign-in. No authenticator code is asked for.
  const step = Date.now() * 1000 + crypto.randomInt(1000);
  const token = crypto.randomBytes(32).toString("base64url");
  const linked = await linking.linkAdmin({
    authUser: auth.user, allowedAuthUserIds: adminAuthUserIds(), phone: body.phone,
    async onLinked(client, user) {
      await client.query("delete from admin_grants where expires_at <= now()");
      await client.query(
        "update admin_grants set revoked_at = now() where auth_user_id = $1 and auth_session_id = $2 and revoked_at is null",
        [id, auth.session.id]
      );
      const grant = await client.query(
        `insert into admin_grants (token_hash, user_id, auth_user_id, auth_session_id, factor_step, expires_at)
         values ($1, $2, $3, $4, $5, now() + $6 * interval '1 second')
         on conflict (auth_user_id, factor_step) do nothing`,
        [sessionDigest(token), user.id, id, auth.session.id, step, SESSION_SECONDS]
      );
      if (!grant.rowCount) throw denied(409, "Please try signing in again.");
    }
  });
  return { user: linked.user, cookie: adminCookie(token) };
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

module.exports = { adminAuthUserIds, allowedIdentity, login, authorized, revoke, adminCookie };
