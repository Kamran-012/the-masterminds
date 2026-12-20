"use strict";
// Sign-up refuses emails that can't receive mail (lib/email-domain.js, lib/neon-auth.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const emailDomain = require("../lib/email-domain");

const fakeDns = (records = {}) => ({
  resolveMx: async domain => {
    if (records[domain]?.error) throw Object.assign(new Error("dns"), { code: records[domain].error });
    if (records[domain]?.mx) return records[domain].mx;
    throw Object.assign(new Error("nx"), { code: "ENOTFOUND" });
  },
  resolve4: async domain => {
    if (records[domain]?.a) return records[domain].a;
    throw Object.assign(new Error("nx"), { code: "ENOTFOUND" });
  }
});

test("typos of common providers get a suggestion", async () => {
  for (const [typed, fixed] of [["ra@kamrangmail.com", "ra@gmail.com"], ["ra@gmial.com", "ra@gmail.com"],
    ["ra@gmail.con", "ra@gmail.com"], ["ra@gmailcom.com", null], ["ra@hotmial.com", "ra@hotmail.com"], ["ra@yaho.com", "ra@yahoo.com"]]) {
    const out = await emailDomain.checkEmail(typed, { resolver: fakeDns() });
    assert.equal(out.ok, false, typed);
    if (fixed) {
      assert.equal(out.suggestion, fixed, typed);
      assert.match(out.error, new RegExp("Did you mean " + fixed.replace(".", "\\.")));
    }
  }
});

test("well-known providers pass without a lookup; real domains pass with mail or address records", async () => {
  const resolver = fakeDns({ "zeyks.com": { mx: [{ exchange: "mx.zeyks.com", priority: 10 }] }, "school.edu.np": { a: ["1.2.3.4"] } });
  for (const email of ["a@gmail.com", "a@yahoo.com", "a@outlook.com", "a@mail.com", "a@zeyks.com", "a@school.edu.np"]) {
    assert.deepEqual(await emailDomain.checkEmail(email, { resolver }), { ok: true }, email);
  }
});

test("a domain that doesn't exist is refused; a DNS failure lets the email through", async () => {
  const resolver = fakeDns({ "slowdns.org": { error: "ETIMEOUT" }, "nullmx.org": { mx: [{ exchange: "." }] } });
  const missing = await emailDomain.checkEmail("a@nosuchplace-xyz.org", { resolver });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /nosuchplace-xyz\.org can't receive email/);
  assert.equal((await emailDomain.checkEmail("a@nullmx.org", { resolver })).ok, false);
  assert.equal((await emailDomain.checkEmail("a@slowdns.org", { resolver })).ok, true);
  assert.equal((await emailDomain.checkEmail("not-an-email", { resolver })).ok, false);
});

test("the auth proxy refuses sign-up and codes for a bad email before Neon Auth is called", async t => {
  const before = { ...process.env };
  Object.assign(process.env, { NEON_AUTH_BASE_URL: "https://auth.example.test/neondb/auth", NEON_AUTH_COOKIE_SECRET: "s".repeat(40), NODE_ENV: "test" });
  const realFetch = globalThis.fetch;
  let upstreamCalls = 0;
  globalThis.fetch = async () => { upstreamCalls++; return new Response("{}", { status: 200 }); };
  t.after(() => { globalThis.fetch = realFetch; process.env = before; });
  const { handleAuthRoute } = require("../lib/neon-auth");
  const options = { checkEmail: email => emailDomain.checkEmail(email, { resolver: fakeDns() }) };
  const srv = http.createServer(async (req, res) => {
    if (!(await handleAuthRoute(req, res, new URL(req.url, "http://x").pathname, options))) { res.writeHead(404); res.end(); }
  });
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  t.after(() => new Promise(r => srv.close(r)));
  const post = async (path, body) => {
    const res = await realFetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() };
  };
  const signup = await post("/api/auth/neon/sign-up/email", { email: "ra@kamrangmail.com", password: "x".repeat(10), name: "R" });
  assert.equal(signup.status, 400);
  assert.equal(signup.json.code, "EMAIL_DOMAIN_INVALID");
  assert.equal(signup.json.suggestion, "ra@gmail.com");
  const code = await post("/api/auth/neon/email-otp/send-verification-otp", { email: "ra@nosuchplace-xyz.org", type: "email-verification" });
  assert.equal(code.status, 400);
  assert.equal(upstreamCalls, 0, "Neon Auth is never asked to create the account or send the code");
});
