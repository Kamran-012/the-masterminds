"use strict";
/* Spelling-tolerant embedding for place names, stored in pgvector.
 *
 * Feature hashing of character 2- and 3-grams over phonetic keys (see
 * lib/place-ai.js phoneticKey), L2-normalised. Variants that sound alike
 * ("Bhatbhateni" / "batbateni" / "भाटभटेनी") land close together in cosine
 * space. It is lexical, not semantic: synonyms are handled before embedding by
 * the type-word and translation normalisation in place-ai. No model, no network,
 * deterministic, so the same function runs in the sync script and per request. */

const DIMENSIONS = 256;

// FNV-1a, 32-bit.
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Embed an array of phonetic keys (one place name or one mention). */
function embedKeys(keys) {
  const v = new Float64Array(DIMENSIONS);
  for (const key of keys) {
    if (!key) continue;
    const padded = `^${key}$`;
    for (const n of [2, 3]) {
      for (let i = 0; i + n <= padded.length; i++) {
        const gram = padded.slice(i, i + n);
        const h = hash(n + gram);
        // Signed hashing keeps collisions from adding up in one direction.
        v[h % DIMENSIONS] += (h & 0x80000000 ? -1 : 1) * (n === 3 ? 1 : 0.5);
      }
    }
    // The whole word as one feature, so an exact word match counts for more than its pieces.
    const h = hash("w" + key);
    v[h % DIMENSIONS] += h & 0x80000000 ? -1.5 : 1.5;
  }
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  return Array.from(v, x => Math.round((x / norm) * 1e5) / 1e5);
}

function cosine(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

/** pgvector text literal: "[0.1,0.2,...]". */
const toVectorLiteral = vector => `[${vector.join(",")}]`;

module.exports = { DIMENSIONS, embedKeys, cosine, toVectorLiteral };
