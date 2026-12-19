"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { once } = require("node:events");

const root = path.join(__dirname, "..");
const pub = path.join(root, "public");
const page = fs.readFileSync(path.join(pub, "download.html"), "utf8");

test("every local link and asset on the app landing page exists", () => {
  const refs = [...page.matchAll(/\s(?:href|src)="([^"]+)"/g)].map(m => m[1]);
  const local = refs.filter(r => r.startsWith("/") && !r.startsWith("//"));
  assert.ok(local.length > 10);
  for (const ref of local) {
    const file = ref.split("#")[0].split("?")[0];
    const target = file === "/" ? "/index.html" : file;
    assert.ok(fs.existsSync(path.join(pub, target)), `missing ${ref}`);
  }
  for (const id of [...page.matchAll(/href="#([^"]+)"/g)].map(m => m[1])) {
    assert.match(page, new RegExp(`id="${id}"`), `no section for #${id}`);
  }
});

test("the landing page uses the shared look and none of the AI Studio leftovers", () => {
  assert.match(page, /href="\/ui\.css"/);
  assert.match(page, /href="\/feature-shell\.css"/);
  assert.match(page, /\/brand\/goride-wordmark\.svg/);
  assert.doesNotMatch(page, /aistudio|WhatsApp|prmpt|faaah/i);
  const css = fs.readFileSync(path.join(pub, "download.css"), "utf8");
  assert.doesNotMatch(css, /#[0-9a-f]{3,6}\b/i, "colours must come from ui.css tokens");
});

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

test("the server answers /download and serves the APK locally", async t => {
  const before = process.env;
  process.env = { ...before, NODE_ENV: "production", VERCEL: "1", DATABASE_URL: "", DATABASE_URL_UNPOOLED: "", SMS_PROVIDER: "disabled" };
  t.after(() => { process.env = before; delete require.cache[require.resolve("../server")]; });
  const server = http.createServer(require("../server"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;

  const html = await fetch(base + "/download");
  assert.equal(html.status, 200);
  assert.match(await html.text(), /Download for Android/);

  const apk = await fetch(base + "/downloads/goride.apk");
  assert.equal(apk.status, 200);
  assert.equal(apk.headers.get("content-type"), "application/vnd.android.package-archive");
  assert.equal(Number((await apk.arrayBuffer()).byteLength), fs.statSync(path.join(pub, "downloads", "goride.apk")).size);
});

test("the home page links to the app page from the menu, the nav and Ways to book", () => {
  const home = fs.readFileSync(path.join(pub, "index.html"), "utf8");
  const links = [...home.matchAll(/href="\/download"/g)];
  assert.equal(links.length, 3);
  assert.match(home, /class="gr-way gr-way-app" href="\/download"/);
  assert.match(home, /id="settingsMenu"[\s\S]*href="\/download"[\s\S]*<\/div>/);
});
