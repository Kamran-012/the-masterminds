"use strict";
/* The Biratnagar place names Gemini should listen for on a recorded call: every curated landmark (with its
 * Nepali spelling) and every named OpenStreetMap place GoRide knows (geo/biratnagar-places.json, about 1,000).
 * Giving Gemini the list makes it write a half-heard name the way GoRide spells it, so the place match works. */
const { LANDMARKS } = require("./biratnagar-landmarks");
let OSM = [];
try { OSM = require("../geo/biratnagar-places.json").places || []; } catch { OSM = []; }

let cached = null;

/** One comma-separated line of names, landmarks first, each name once. "Traffic Chowk (ट्राफिक चोक)". */
function placeVocabulary() {
  if (cached !== null) return cached;
  const seen = new Set();
  const out = [];
  const add = (rawName, rawNe) => {
    // Commas separate the list, so a name never carries one.
    const name = String(rawName || "").replace(/,/g, " ").replace(/\s+/g, " ").trim();
    const ne = String(rawNe || "").replace(/,/g, " ").replace(/\s+/g, " ").trim();
    const key = name.toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(ne ? name + " (" + ne + ")" : name);
  };
  for (const lm of LANDMARKS) add(lm.name, lm.ne);
  for (const p of OSM) if (p.cat !== "city") add(p.name, p.ne);
  cached = out.join(", ");
  return cached;
}

module.exports = { placeVocabulary };
