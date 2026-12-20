const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
const page = fs.readFileSync(path.join(__dirname, "..", "public", "greeting.js"), "utf8");

test("the phone's ring needs the upload secret; reading the ring time needs nothing and stores nothing about the caller", () => {
  const start = server.indexOf("async function handleRing");
  const fn = server.slice(start, server.indexOf("\n}\n", start));
  assert.match(fn, /if \(req\.method === "POST"\) \{\s+if \(!hasUploadSecret\(req\)\) return sendJson\(res, 401/);
  assert.match(fn, /create table if not exists voice_ring \(id int primary key, at timestamptz not null\)/);
  assert.doesNotMatch(fn, /phone|caller|body/i);
  assert.match(server, /pathname !== RECORDING_PATH && pathname !== RING_PATH &&/);
  assert.match(server, /if \(pathname === RING_PATH\) return handleRing\(req, res\);/);
});

test("the greeting page plays only for fresh rings after Start", () => {
  assert.match(page, /fetch\("\/api\/voice\/ring"/);
  assert.match(page, /if \(!first && Date\.parse\(d\.now\) - Date\.parse\(d\.at\) < 20000\)/);
  assert.match(page, /setInterval\(poll, 1000\)/);
});
