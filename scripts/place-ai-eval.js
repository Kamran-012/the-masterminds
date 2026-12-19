#!/usr/bin/env node
/* Runs the place AI test set and prints accuracy.
 *
 *   node scripts/place-ai-eval.js                      # offline, calls lib/place-ai.js directly
 *   node scripts/place-ai-eval.js --url http://localhost:3000
 *   node scripts/place-ai-eval.js --url https://the-masterminds.vercel.app --verbose
 *   node scripts/place-ai-eval.js --json               # machine-readable summary
 *   node scripts/place-ai-eval.js --url ... --rules-only  # send "llm": false (no Gemini, deterministic)
 *
 * Cases live in public/place-ai-cases.json (the demo page runs the same set).
 * Exit code is 0 whatever the score, so it can be used in a demo without CI noise;
 * pass --min 0.8 to fail below a given accuracy. */
"use strict";
const path = require("path");
const fs = require("fs");
const score = require("../public/place-ai-score.js");

const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const url = opt("--url");
const min = opt("--min") ? Number(opt("--min")) : null;
const verbose = args.includes("--verbose") || args.includes("-v");
const asJson = args.includes("--json");
const rulesOnly = args.includes("--rules-only");
const token = process.env.VOICE_BOOKING_WEBHOOK_SECRET || "";

const { cases } = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "public", "place-ai-cases.json"), "utf8"));

async function ask(text) {
  if (!url) {
    const placeAi = require("../lib/place-ai");
    return placeAi.understand({ text }, { limit: 5, llm: false });
  }
  const res = await fetch(url.replace(/\/$/, "") + "/api/places/understand", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: JSON.stringify(rulesOnly ? { text, limit: 5, llm: false } : { text, limit: 5 })
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function describe(resp) {
  const one = r => r ? `${r.name || "—"} ${Math.round((r.confidence || 0) * 100)}% ${r.status}${r.relation ? " [" + r.relation.type + "]" : ""}${r.chosenBy ? " by " + r.chosenBy : ""}` : "—";
  return resp.mode === "trip" ? `${one(resp.pickup)}  →  ${one(resp.destination)}` : one(resp.place);
}

(async () => {
  const results = [];
  const started = Date.now();
  for (const tc of cases) {
    try {
      const resp = await ask(tc.text);
      results.push({ tc, resp, grade: score.gradeCase(tc, resp) });
    } catch (err) {
      results.push({ tc, error: err.message, grade: { ok: false, top3: false, ends: {} } });
    }
  }
  const s = score.summarise(results);
  if (asJson) {
    console.log(JSON.stringify({ target: url || "offline", rulesOnly, ...s }, null, 2));
  } else {
    const pct = x => (x * 100).toFixed(0) + "%";
    const methods = results.reduce((m, r) => { const k = r.resp && r.resp.method; if (k) m[k] = (m[k] || 0) + 1; return m; }, {});
    console.log(`Place AI test set: ${s.total} requests, target ${url || "offline (lib/place-ai.js)"}${rulesOnly ? ", rules only" : ""}, ${Date.now() - started} ms`);
    if (Object.keys(methods).length) console.log(`Chosen by: ${Object.entries(methods).map(([k, v]) => `${k} ${v}`).join(", ")}`);
    console.log("");
    for (const r of results) {
      if (!verbose && r.grade.ok) continue;
      const mark = r.grade.ok ? "PASS" : (r.grade.top3 ? "TOP3" : "FAIL");
      console.log(`${mark}  ${r.tc.id.padEnd(8)} ${r.tc.text}`);
      if (r.error) { console.log(`        error: ${r.error}`); continue; }
      console.log(`        got:  ${describe(r.resp)}`);
      for (const [end, g] of Object.entries(r.grade.ends)) if (g && !g.ok) console.log(`        ${end}: ${g.why}`);
    }
    console.log(`\nCorrect (whole request): ${s.ok}/${s.total} = ${pct(s.accuracy)}`);
    console.log(`Right place in top 3:    ${s.top3}/${s.total} = ${pct(s.top3Accuracy)}`);
    console.log(`Places named correctly:  ${pct(s.endAccuracy)} of ends that name a real place`);
    console.log(`Hand-over when it should: ${s.handoffCorrect}/${s.handoffTotal}`);
    if (s.errors) console.log(`Errors: ${s.errors}`);
    console.log("\nBy language:");
    for (const [k, v] of Object.entries(s.byLang)) console.log(`  ${(score.LANG_NAMES[k] || k).padEnd(22)} ${v.ok}/${v.total}`);
  }
  if (min != null && s.accuracy < min) process.exitCode = 1;
})();
