"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { once } = require("node:events");

const root = path.join(__dirname, "..");
const pub = path.join(root, "public");
const APK_LINK = 'href="/downloads/goride.apk" download="GoRide.apk"';

test("Vercel serves the APK as a static file before the server.js catch-all", () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8"));
  assert.ok(cfg.builds.some(b => b.use === "@vercel/static" && b.src === "public/downloads/*.apk"));
  const apkRoute = cfg.routes.findIndex(r => r.dest === "/public/downloads/$1");
  const catchAll = cfg.routes.findIndex(r => r.dest === "server.js");
  assert.ok(apkRoute >= 0 && apkRoute < catchAll);
  assert.ok(new RegExp(cfg.routes[apkRoute].src).test("/downloads/goride.apk"));
  assert.equal(cfg.routes[apkRoute].headers["Content-Type"], "application/vnd.android.package-archive");
  assert.ok(fs.statSync(path.join(pub, "downloads", "goride.apk")).size > 1_000_000);
});

test("the old landing page is gone and nothing links to it", () => {
  assert.equal(fs.existsSync(path.join(pub, "download.html")), false);
  for (const page of fs.readdirSync(pub).filter(f => f.endsWith(".html"))) {
    assert.doesNotMatch(fs.readFileSync(path.join(pub, page), "utf8"), /href="\/download(\.html)?"/, page);
  }
});

test("the home page downloads the APK from the nav, the menu and Ways to book", () => {
  const home = fs.readFileSync(path.join(pub, "index.html"), "utf8");
  assert.equal(home.split(APK_LINK).length - 1, 3);
  assert.match(home, /class="gr-way gr-way-app" href="\/downloads\/goride\.apk"/);
  assert.match(home, /id="settingsMenu"[\s\S]*href="\/downloads\/goride\.apk"/);
});

test("the sign-in page has Download app beside the logo, top right", () => {
  const auth = fs.readFileSync(path.join(pub, "auth.html"), "utf8");
  const top = auth.match(/<div class="auth-top">([\s\S]*?)<\/div>/);
  assert.ok(top, "logo row missing");
  assert.match(top[1], new RegExp('class="brand"[\\s\\S]*class="auth-get-app" ' + APK_LINK));
  assert.match(auth, /\.auth-top\{display:flex;[^}]*justify-content:space-between/);
});

test("the server serves the APK locally with the Android type", async t => {
  const before = process.env;
  process.env = { ...before, NODE_ENV: "production", VERCEL: "1", DATABASE_URL: "", DATABASE_URL_UNPOOLED: "", SMS_PROVIDER: "disabled" };
  t.after(() => { process.env = before; delete require.cache[require.resolve("../server")]; });
  const server = http.createServer(require("../server"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;

  const apk = await fetch(base + "/downloads/goride.apk");
  assert.equal(apk.status, 200);
  assert.equal(apk.headers.get("content-type"), "application/vnd.android.package-archive");
  assert.equal((await apk.arrayBuffer()).byteLength, fs.statSync(path.join(pub, "downloads", "goride.apk")).size);
  assert.equal((await fetch(base + "/download")).status, 404);
});
