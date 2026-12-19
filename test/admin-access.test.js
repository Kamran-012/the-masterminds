const test = require("node:test");
const assert = require("node:assert/strict");
const { allowedIdentity, login, authorized, adminCookie } = require("../lib/admin-access");

const session = { user: { id: "a", emailVerified: true }, session: {
  id: "session-a", userId: "a", expiresAt: new Date(Date.now() + 60000).toISOString()
} };

test("admin identity requires a verified, unexpired Neon session", () => {
  assert.equal(allowedIdentity(session), true);
  assert.equal(allowedIdentity({ ...session, user: { id: "a", emailVerified: false } }), false);
  assert.equal(allowedIdentity({ ...session, session: { ...session.session, userId: "b" } }), false);
  assert.equal(allowedIdentity({ ...session, session: { ...session.session, expiresAt: new Date(0).toISOString() } }), false);
  assert.equal(allowedIdentity(null), false);
});

test("production cookies require HTTPS, are HttpOnly and expire on logout", () => {
  const env = { NODE_ENV: "production" };
  assert.match(adminCookie("token", env), /HttpOnly; SameSite=Strict; Path=\/; Max-Age=28800; Secure/);
  assert.match(adminCookie(null, env), /^goride_admin_session=;.*Max-Age=0; Secure/);
});

test("admin login accepts only a verified account linked to an admin profile", async () => {
  await assert.rejects(login({}, null), { status: 401 });
  await assert.rejects(
    login({ query: async () => ({ rowCount: 0, rows: [] }) }, { ...session, user: { id: "a", emailVerified: false } }),
    { status: 403 }
  );
  await assert.rejects(
    login({ query: async () => ({ rowCount: 0, rows: [] }) }, session),
    { status: 403, message: "This account is not an administrator." }
  );
  const statements = [];
  const db = {
    async query(sql, params) {
      statements.push(sql);
      assert.deepEqual(params, ["a"]);
      return { rowCount: 1, rows: [{ id: "admin-1", name: "Admin", phone: "9800000000", role: "admin" }] };
    },
    async withClient(callback) {
      return callback({ async query() { return { rowCount: 1, rows: [] }; } });
    }
  };
  const result = await login(db, session);
  assert.equal(result.user.role, "admin");
  assert.match(result.cookie, /^goride_admin_session=[A-Za-z0-9_-]{43};/);
  assert.match(statements[0], /role = 'admin' and neon_auth_user_id = \$1/);
});

test("a role alone or a cookie alone cannot authorize an administrator", async () => {
  const db = { query: () => assert.fail("a missing credential should stop authorization before the database") };
  assert.equal(await authorized(db, { headers: {} }, session, { role: "admin" }), false);
  const req = { headers: { cookie: "goride_admin_session=" + "a".repeat(43) } };
  assert.equal(await authorized(db, req, null, { role: "admin" }), false);
  assert.equal(await authorized(db, req, session, { role: "passenger" }), false);
});
