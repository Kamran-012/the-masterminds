/* Scoring for the place AI test set (public/place-ai-cases.json).
 * Shared by the demo page (browser) and scripts/place-ai-eval.js (Node), so both
 * report the same accuracy. Works on responses from /api/places/understand as
 * described in docs/PLACE_AI.md. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.PlaceAiScore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // Below this, the call system should hand over to a person (docs/PLACE_AI.md).
  const HANDOFF_BELOW = 0.5;

  function norm(s) {
    return String(s || "").toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }

  function isHandoff(res) {
    if (!res) return true;
    if (res.status === "not_found") return true;
    return !(Number(res.confidence) >= HANDOFF_BELOW);
  }

  function nameMatches(item, expected) {
    if (!item) return false;
    const names = [item.name, item.bookingName, item.label].map(norm).filter(Boolean);
    return expected.some(e => {
      const want = norm(e);
      return names.some(n => n === want);
    });
  }

  // Grade one end (pickup, destination or place) against its expectation.
  function gradeEnd(res, expected, relationWanted) {
    if (expected === undefined) return null;
    if (expected === null) {
      const ok = !res;
      return { ok, top3: ok, handoffCase: false, why: ok ? "" : "expected no place for this end" };
    }
    if (expected === "handoff") {
      const ok = isHandoff(res);
      return { ok, top3: ok, handoffCase: true, why: ok ? "" : `expected a hand-over, got ${res.name} (${pct(res.confidence)})` };
    }
    if (!res) return { ok: false, top3: false, handoffCase: false, why: "nothing found for this end" };
    const top1 = !isHandoff(res) && nameMatches(res, expected);
    const top3 = top1 || (res.candidates || []).slice(0, 3).some(c => nameMatches(c, expected));
    let relationOk = true;
    if (relationWanted) relationOk = !!(res.relation && res.relation.type === relationWanted);
    const ok = top1 && relationOk;
    let why = "";
    if (!top1) why = isHandoff(res) && nameMatches(res, expected)
      ? `right place but confidence ${pct(res.confidence)} would hand over`
      : `got ${res.name || "nothing"}, expected ${expected[0]}`;
    else if (!relationOk) why = `place right, but missed "${relationWanted}"`;
    return { ok, top3, handoffCase: false, relationOk, why };
  }

  function pct(c) { return Math.round((Number(c) || 0) * 100) + "%"; }

  // Grade a whole case. Returns { ok, top3, ends: { pickup|destination|place: grade } }.
  function gradeCase(tc, response) {
    const exp = tc.expect || {};
    const rel = tc.relation || {};
    const ends = {};
    if ("place" in exp) {
      // A single place may come back in single mode, or as one end of a trip.
      let res = response.mode === "single" ? response.place
        : (response.pickup && !response.destination ? response.pickup
          : (!response.pickup && response.destination ? response.destination : response.pickup || response.destination));
      ends.place = gradeEnd(res || null, exp.place, rel.place);
    } else {
      const trip = response.mode === "trip" ? response
        : { pickup: response.fieldHint === "destination" ? null : response.place, destination: response.fieldHint === "destination" ? response.place : null };
      if ("pickup" in exp) ends.pickup = gradeEnd(trip.pickup || null, exp.pickup, rel.pickup);
      if ("destination" in exp) ends.destination = gradeEnd(trip.destination || null, exp.destination, rel.destination);
    }
    const grades = Object.values(ends).filter(Boolean);
    return { ok: grades.every(g => g.ok), top3: grades.every(g => g.top3), ends };
  }

  // Summarise graded results: [{ tc, grade, error? }].
  function summarise(results) {
    const total = results.length;
    const ok = results.filter(r => r.grade && r.grade.ok).length;
    const top3 = results.filter(r => r.grade && r.grade.top3).length;
    const allEnds = results.flatMap(r => r.grade ? Object.values(r.grade.ends).filter(Boolean) : []);
    const handoffEnds = allEnds.filter(g => g.handoffCase);
    const placeEnds = allEnds.filter(g => !g.handoffCase && g.relationOk !== undefined);
    const byLang = {};
    for (const r of results) {
      const k = r.tc.lang || "other";
      byLang[k] = byLang[k] || { total: 0, ok: 0 };
      byLang[k].total++;
      if (r.grade && r.grade.ok) byLang[k].ok++;
    }
    return {
      total, ok, top3,
      accuracy: total ? ok / total : 0,
      top3Accuracy: total ? top3 / total : 0,
      endAccuracy: placeEnds.length ? placeEnds.filter(g => g.ok).length / placeEnds.length : 0,
      handoffCorrect: handoffEnds.filter(g => g.ok).length,
      handoffTotal: handoffEnds.length,
      errors: results.filter(r => r.error).length,
      byLang
    };
  }

  const LANG_NAMES = { en: "English", "ne-roman": "Romanized Nepali", ne: "Nepali (Devanagari)", mai: "Maithili", hi: "Hindi" };

  return { HANDOFF_BELOW, isHandoff, gradeCase, summarise, LANG_NAMES, norm };
});
