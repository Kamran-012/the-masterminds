"use strict";
// public/map-style-fix.js: numeric filters on a missing property must not warn in MapLibre's worker
// ("Expected value to be of type number, but found null instead.").
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { fixStyle, fixExpr } = require("../public/map-style-fix.js");

test("a numeric comparison on a feature property gets a default that keeps the comparison false", () => {
  assert.deepEqual(fixExpr(["<=", ["get", "ref_length"], 6]), ["<=", ["coalesce", ["get", "ref_length"], 1e9], 6]);
  assert.deepEqual(fixExpr([">=", ["get", "rank"], 3]), [">=", ["coalesce", ["get", "rank"], -1e9], 3]);
  assert.deepEqual(fixExpr(["all", ["==", ["get", "class"], "country"], ["<", ["get", "rank"], 7]]),
    ["all", ["==", ["get", "class"], "country"], ["<", ["coalesce", ["get", "rank"], 1e9], 7]]);
  // Equality, strings and old-style filters are left alone.
  assert.deepEqual(fixExpr(["==", ["get", "rank"], 1]), ["==", ["get", "rank"], 1]);
  assert.deepEqual(fixExpr(["<=", "rank", 6]), ["<=", "rank", 6]);
});

test("fixing twice changes nothing more", () => {
  const style = { layers: [{ id: "a", filter: ["all", ["<=", ["get", "ref_length"], 6]] }] };
  const once = JSON.stringify(fixStyle(JSON.parse(JSON.stringify(style))));
  assert.equal(JSON.stringify(fixStyle(JSON.parse(once))), once);
});

test("public/map-style.json has no numeric filter that can meet a missing property", () => {
  const style = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "public", "map-style.json"), "utf8"));
  const bare = [];
  const walk = (x, id) => {
    if (!Array.isArray(x)) return;
    if (x.length === 3 && ["<", "<=", ">", ">="].includes(x[0]) && Array.isArray(x[1]) && x[1][0] === "get") bare.push(id + ": " + JSON.stringify(x));
    x.forEach(v => walk(v, id));
  };
  for (const layer of style.layers) walk(layer.filter, layer.id);
  assert.deepEqual(bare, []);
  assert.equal(JSON.stringify(fixStyle(JSON.parse(JSON.stringify(style)))), JSON.stringify(style), "already fixed");
});

test("the admin and sign-in background maps load the hosted style through the fix", () => {
  for (const page of ["admin.html", "auth.html"]) {
    const html = fs.readFileSync(path.join(__dirname, "..", "public", page), "utf8");
    assert.match(html, /<script src="\/map-style-fix\.js"><\/script>/, page);
    assert.match(html, /goRideFixStyle\(style\)/, page);
    assert.ok(html.indexOf("/map-style-fix.js") < html.indexOf("maplibre-gl.js\""), page + ": the fix loads before the map");
  }
});
