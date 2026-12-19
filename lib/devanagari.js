"use strict";
/* Devanagari <-> Latin helpers for Nepali and Maithili place names.
 *
 * toLatin() is a readable romanization with Nepali schwa deletion
 * ("विराटनगर" -> "biratnagar", "मन्दिर" -> "mandir", "पछाडि" -> "pachhadi").
 * toDevanagari() is an approximate reverse used only to show a Devanagari
 * spelling for places OpenStreetMap has no name:ne for; results are marked as
 * generated wherever they are stored.
 * No dependencies, no I/O: safe to use at request time and in the browser. */

const DIGITS = { "०": "0", "१": "1", "२": "2", "३": "3", "४": "4", "५": "5", "६": "6", "७": "7", "८": "8", "९": "9" };

const CONSONANTS = {
  "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "ng",
  "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "n",
  "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n",
  "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
  "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m",
  "य": "y", "र": "r", "ल": "l", "ळ": "l", "व": "v",
  "श": "sh", "ष": "sh", "स": "s", "ह": "h",
  "क़": "k", "ख़": "kh", "ग़": "g", "ज़": "z", "ड़": "r", "ढ़": "rh", "फ़": "f", "य़": "y"
};
const NUKTA_BASE = { "क": "क़", "ख": "ख़", "ग": "ग़", "ज": "ज़", "ड": "ड़", "ढ": "ढ़", "फ": "फ़", "य": "य़" };
const VOWELS = {
  "अ": "a", "आ": "a", "इ": "i", "ई": "i", "उ": "u", "ऊ": "u", "ऋ": "ri", "ॠ": "ri",
  "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au", "ऍ": "e", "ऑ": "o", "ऌ": "li"
};
const MATRAS = {
  "ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "u", "ृ": "ri", "ॄ": "ri",
  "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ॅ": "e", "ॉ": "o", "ॢ": "li"
};
const HALANT = "्";
const NUKTA = "़";
const ANUSVARA = "ं";
const CHANDRABINDU = "ँ";
const VISARGA = "ः";
const LABIALS = new Set(["p", "ph", "b", "bh", "m"]);

const isDevanagari = ch => ch >= "\u0900" && ch <= "\u097F";
const hasDevanagari = text => /[\u0900-\u097F]/.test(String(text || ""));

function devanagariDigitsToAscii(text) {
  return String(text ?? "").replace(/[०-९]/g, d => DIGITS[d]);
}

/* Split one Devanagari word into aksharas: { onset: [consonants], vowel, inherent, coda } */
function aksharas(word) {
  const units = [];
  const chars = Array.from(word.normalize("NFC"));
  let i = 0;
  while (i < chars.length) {
    let ch = chars[i];
    if (chars[i + 1] === NUKTA && NUKTA_BASE[ch]) { ch = NUKTA_BASE[ch]; i++; }
    if (CONSONANTS[ch]) {
      const onset = [CONSONANTS[ch]];
      i++;
      // Conjuncts: consonant + halant + consonant ...
      while (chars[i] === HALANT) {
        let next = chars[i + 1];
        if (chars[i + 2] === NUKTA && NUKTA_BASE[next]) { next = NUKTA_BASE[next]; i++; }
        if (!CONSONANTS[next]) { i++; break; }
        onset.push(CONSONANTS[next]);
        i += 2;
      }
      let vowel = "a";
      let inherent = true;
      let dead = false;
      if (chars[i] === NUKTA) i++;
      if (MATRAS[chars[i]]) { vowel = MATRAS[chars[i]]; inherent = false; i++; }
      else if (chars[i] === HALANT) { vowel = ""; inherent = false; dead = true; i++; }
      let coda = "";
      while (chars[i] === ANUSVARA || chars[i] === CHANDRABINDU || chars[i] === VISARGA) {
        if (chars[i] !== VISARGA) coda = "n";
        i++;
      }
      units.push({ onset, vowel, inherent, coda, dead });
    } else if (VOWELS[ch]) {
      i++;
      let coda = "";
      while (chars[i] === ANUSVARA || chars[i] === CHANDRABINDU || chars[i] === VISARGA) {
        if (chars[i] !== VISARGA) coda = "n";
        i++;
      }
      units.push({ onset: [], vowel: VOWELS[ch], inherent: false, coda, dead: false });
    } else {
      i++; // stray sign: ignore
    }
  }
  return units;
}

/* Nepali/Hindi schwa deletion, left to right:
 * - the inherent "a" of the last akshara is dropped (unless it is a conjunct or the only one);
 * - a medial inherent "a" is dropped when the previous akshara keeps its vowel,
 *   this akshara is a single consonant, and the next akshara is a single consonant with a vowel. */
function deleteSchwa(units) {
  const n = units.length;
  const drop = new Array(n).fill(false);
  if (n > 1) {
    const last = units[n - 1];
    if (last.inherent && last.onset.length === 1 && !last.coda) drop[n - 1] = true;
  }
  for (let k = 1; k < n - 1; k++) {
    const u = units[k];
    if (!u.inherent || u.coda || u.onset.length !== 1) continue;
    const prev = units[k - 1];
    const next = units[k + 1];
    const prevHasVowel = !prev.dead && !drop[k - 1] && prev.vowel;
    const nextOk = next.onset.length === 1 && !next.dead && (next.vowel && !drop[k + 1]);
    if (prevHasVowel && nextOk) drop[k] = true;
  }
  return drop;
}

function wordToLatin(word) {
  const units = aksharas(word);
  const drop = deleteSchwa(units);
  let out = "";
  units.forEach((u, k) => {
    const onset = u.onset.map((c, j) => (c === "v" && k === 0 && j === 0 ? "b" : c)).join("");
    let coda = u.coda;
    if (coda) {
      const next = units[k + 1];
      if (next && LABIALS.has(next.onset[0])) coda = "m";
    }
    out += onset + (drop[k] ? "" : u.vowel) + coda;
  });
  return out;
}

/** Romanize any text: Devanagari runs are transliterated, everything else is kept. */
function toLatin(text) {
  const src = devanagariDigitsToAscii(String(text ?? "").normalize("NFC")).replace(/[।॥]/g, " ");
  let out = "";
  let run = "";
  for (const ch of src) {
    if (isDevanagari(ch)) run += ch;
    else {
      if (run) { out += wordToLatin(run); run = ""; }
      out += ch;
    }
  }
  if (run) out += wordToLatin(run);
  return out;
}

/* ------------------- Latin -> approximate Devanagari ------------------- */

const WORD_NE = {
  chowk: "चोक", chok: "चोक", chauk: "चोक", mandir: "मन्दिर", temple: "मन्दिर", hospital: "अस्पताल",
  school: "स्कुल", college: "कलेज", campus: "क्याम्पस", road: "रोड", marg: "मार्ग", path: "पथ",
  tole: "टोल", tol: "टोल", bazar: "बजार", bazaar: "बजार", market: "मार्केट", bank: "बैंक", hotel: "होटल",
  park: "पार्क", bridge: "पुल", pul: "पुल", ward: "वडा", shree: "श्री", shri: "श्री", sri: "श्री",
  secondary: "माध्यमिक", primary: "प्राथमिक", higher: "उच्च", basic: "आधारभूत", english: "इङ्लिस",
  boarding: "बोर्डिङ", academy: "एकेडेमी", clinic: "क्लिनिक", pharmacy: "फार्मेसी", medical: "मेडिकल",
  office: "कार्यालय", police: "प्रहरी", station: "स्टेसन", bus: "बस", stop: "स्टप", gate: "गेट",
  masjid: "मस्जिद", mosque: "मस्जिद", church: "चर्च", gumba: "गुम्बा", pokhari: "पोखरी", mill: "मिल",
  mills: "मिल्स", traffic: "ट्राफिक", main: "मेन", new: "न्यू", city: "सिटी", center: "सेन्टर", centre: "सेन्टर",
  nagar: "नगर", biratnagar: "विराटनगर", morang: "मोरङ", koshi: "कोशी", nepal: "नेपाल", and: "एण्ड",
  store: "स्टोर", stores: "स्टोर्स", shop: "पसल", restaurant: "रेस्टुरेन्ट", cafe: "क्याफे", pvt: "प्रा.", ltd: "लि."
};

const LATIN_CONS = [
  ["chh", "छ"], ["ksh", "क्ष"], ["kh", "ख"], ["gh", "घ"], ["ch", "च"], ["jh", "झ"], ["th", "थ"], ["dh", "ध"],
  ["ph", "फ"], ["bh", "भ"], ["sh", "श"], ["ng", "ङ"], ["k", "क"], ["g", "ग"], ["c", "क"], ["j", "ज"],
  ["t", "त"], ["d", "द"], ["n", "न"], ["p", "प"], ["b", "ब"], ["m", "म"], ["y", "य"], ["r", "र"],
  ["l", "ल"], ["v", "व"], ["w", "व"], ["s", "स"], ["h", "ह"], ["f", "फ"], ["z", "ज"], ["q", "क"], ["x", "क्स"]
];
const LATIN_VOWELS = [
  ["aa", "आ", "ा"], ["ai", "ऐ", "ै"], ["au", "औ", "ौ"], ["ee", "ई", "ी"], ["oo", "ऊ", "ू"], ["ou", "औ", "ौ"],
  ["ow", "ओ", "ो"], ["a", "अ", ""], ["i", "इ", "ि"], ["u", "उ", "ु"], ["e", "ए", "े"], ["o", "ओ", "ो"]
];

function latinWordToDevanagari(word) {
  const lower = word.toLowerCase();
  if (WORD_NE[lower]) return WORD_NE[lower];
  if (!/^[a-z]+$/.test(lower)) return word;
  let out = "";
  let i = 0;
  let pendingConsonant = false;
  while (i < lower.length) {
    const vowel = LATIN_VOWELS.find(([lat]) => lower.startsWith(lat, i));
    if (vowel) {
      const [lat, independent, matra] = vowel;
      const end = i + lat.length >= lower.length;
      if (pendingConsonant) {
        // A word-final "a" is usually long in Nepali names ("Dharan" aside): रानी, सीता.
        if (lat === "a" && end && out.length > 1) out += "ा";
        else if (lat === "i" && end) out += "ी";
        else out += matra;
      } else {
        out += independent;
      }
      pendingConsonant = false;
      i += lat.length;
      continue;
    }
    const cons = LATIN_CONS.find(([lat]) => lower.startsWith(lat, i));
    if (!cons) { i++; continue; }
    if (pendingConsonant) out += HALANT;
    out += cons[1];
    pendingConsonant = true;
    i += cons[0].length;
  }
  return out;
}

/** Approximate Devanagari spelling for a Latin name (display only). */
function toDevanagari(text) {
  return String(text ?? "").replace(/[A-Za-z]+/g, latinWordToDevanagari);
}

module.exports = { toLatin, toDevanagari, hasDevanagari, devanagariDigitsToAscii, wordToLatin };
