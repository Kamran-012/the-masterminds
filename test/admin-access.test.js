const test = require("node:test");
const assert = require("node:assert/strict");
const { allowedIdentity, login, authorized, adminCookie } = require("../lib/admin-access");

const env = {
  GORIDE_ADMIN_AUTH_USER_IDS: "a,b"
};
const session = { user: { id: "a", emailVerified: true }, session: {
  id: "session-a", userId: "a", expiresAt: new Date(Date.now() + 60000).toISOString()
} };

test("admin authorization requires an individually verified and allowlisted Neon identity", () => {
  assert.equal(allowedIdentity(session, env), true);
  assert.equal(allowedIdentity(session, { ...env, GORIDE_ADMIN_AUTH_USER_IDS: "b" }), false);
  assert.equal(allowedIdentity({ ...session, user: { id: "a", emailVerified: false } }, env), false);
  assert.equal(allowedIdentity({ ...session, session: { ...session.session, userId: "b" } }, env), false);
  assert.equal(allowedIdentity({ ...session, session: { ...session.session, expiresAt: new Date(0).toISOString() } }, env), false);
  assert.equal(allowedIdentity(null, env), false);
});

test("production cookies require HTTPS, are HttpOnly and expire on logout", () => {
  const env = { NODE_ENV: "production" };
  assert.match(adminCookie("token", env), /HttpOnly; SameSite=Strict; Path=\/; Max-Age=28800; Secure/);
  assert.match(adminCookie(null, env), /^goride_admin_session=;.*Max-Age=0; Secure/);
});

function fakeLogin(attempts = 1) {
  const grants = [];
  const db = { query: async () => ({ rows: [{ attempts }] }) };
  const linking = {
    async linkAdmin({ authUser, onLinked }) {
      const user = { id: "user-" + authUser.id, name: "Staff", phone: "9800000000", role: "admin" };
      await onLinked({ query: async (sql, params) => { if (/insert into admin_grants/.test(sql)) grants.push(params); return { rowCount: 1 }; } }, user);
      return { user };
    }
  };
  return { db, linking, grants };
}

async function withStaff(ids, fn) {
  const before = process.env.GORIDE_ADMIN_AUTH_USER_IDS;
  process.env.GORIDE_ADMIN_AUTH_USER_IDS = ids;
  try { return await fn(); } finally {
    if (before === undefined) delete process.env.GORIDE_ADMIN_AUTH_USER_IDS; else process.env.GORIDE_ADMIN_AUTH_USER_IDS = before;
  }
}

test("staff on the list sign in with a verified email and password, no authenticator code", async () => {
  await withStaff("a", async () => {
    const { db, linking, grants } = fakeLogin();
    const result = await login(db, linking, session, {});
    assert.equal(result.user.role, "admin");
    assert.match(result.cookie, /^goride_admin_session=[A-Za-z0-9_-]{43};/);
    assert.equal(grants.length, 1, "an admin session grant is stored");
  });
});

test("admin sign-in still refuses accounts that are not on the staff list or not verified", async () => {
  await withStaff("b", async () => {
    await assert.rejects(login(fakeLogin().db, fakeLogin().linking, session, {}), { status: 403 });
  });
  await withStaff("a", async () => {
    const unverified = { ...session, user: { id: "a", emailVerified: false } };
    await assert.rejects(login(fakeLogin().db, fakeLogin().linking, unverified, {}), { status: 403 });
    await assert.rejects(login(fakeLogin().db, fakeLogin().linking, null, {}), { status: 401 });
  });
});

test("repeated admin sign-ins are rate limited", async () => {
  await withStaff("a", async () => {
    const { db, linking } = fakeLogin(9);
    await assert.rejects(login(db, linking, session, {}), { status: 429 });
  });
});

test("a role alone or a cookie alone cannot authorize an administrator", async () => {
  const db = { query: () => assert.fail("a missing credential should stop authorization before the database") };
  assert.equal(await authorized(db, { headers: {} }, session, { role: "admin" }), false);
  const req = { headers: { cookie: "goride_admin_session=" + "a".repeat(43) } };
  assert.equal(await authorized(db, req, null, { role: "admin" }), false);
  assert.equal(await authorized(db, req, session, { role: "passenger" }), false);
});
