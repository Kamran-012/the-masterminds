"use strict";
/* The caller's mobile number, said out loud, for the call desk's "Answer by itself" mode (public/call-desk.js).
 * The phone answers by itself, so nobody reads the number off its screen: GoRide asks for it, and speech to text
 * gives digits (98…, ९८…) or number words (नौ आठ…, nine eight…). Loaded in the browser as window.CallerNumber
 * and by the tests with require(). */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CallerNumber = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const DEVANAGARI = "०१२३४५६७८९";
  const WORDS = [
    ["0", ["zero", "oh", "शून्य", "सुन्ना", "सुन्य", "shunya", "sunna"]],
    ["1", ["one", "एक", "ek"]],
    ["2", ["two", "दुई", "दो", "dui", "do"]],
    ["3", ["three", "तीन", "तिन", "teen", "tin"]],
    ["4", ["four", "चार", "char", "chaar"]],
    ["5", ["five", "पाँच", "पांच", "पाच", "panch", "paanch"]],
    ["6", ["six", "छ", "छह", "छः", "chha", "cha", "chhe"]],
    ["7", ["seven", "सात", "saat", "sat"]],
    ["8", ["eight", "आठ", "aath", "ath"]],
    ["9", ["nine", "नौ", "nau"]]
  ];
  const DOUBLE = ["double", "डबल", "dabal"];
  const TRIPLE = ["triple", "ट्रिपल", "tripal"];

  function toDigits(text) {
    let out = "";
    let repeat = 1;
    const tokens = String(text || "").toLowerCase().replace(/[०-९]/g, d => String(DEVANAGARI.indexOf(d)))
      .split(/[\s,.;:!?()"'।-]+/).filter(Boolean);
    // "मेरो नम्बर ९८… छ" ends with छ ("is"), which is also the word for six.
    while (tokens.length && ["छ", "छः", "cha", "chha", "हो", "ho"].includes(tokens[tokens.length - 1])) tokens.pop();
    for (const token of tokens) {
      if (DOUBLE.includes(token)) { repeat = 2; continue; }
      if (TRIPLE.includes(token)) { repeat = 3; continue; }
      if (/^\d+$/.test(token)) { out += token.length === 1 ? token.repeat(repeat) : token; repeat = 1; continue; }
      const found = WORDS.find(([, names]) => names.includes(token));
      if (found) { out += found[0].repeat(repeat); repeat = 1; }
    }
    return out;
  }

  /** "98XXXXXXXX" from what the caller said, or null when it isn't one Nepali mobile number. */
  function parse(text) {
    let digits = toDigits(text);
    if (digits.startsWith("977") && digits.length === 13) digits = digits.slice(3);
    if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
    return /^9\d{9}$/.test(digits) ? digits : null;
  }

  /** The number read back digit by digit, so the caller can check it. */
  function spell(number, lang) {
    const digits = String(number).split("");
    return lang === "en" ? digits.join(" ") : digits.map(d => DEVANAGARI[Number(d)]).join(" ");
  }

  const YES = ["हो", "हजुर", "हुन्छ", "ठिक", "ठीक", "हाँ", "हँ", "जी", "ho", "hajur", "huncha", "yes", "yeah", "ok", "okay", "correct", "haan", "ji", "sahi", "सही"];
  const NO = ["होइन", "हैन", "नाइँ", "नहीं", "hoina", "haina", "no", "nope", "wrong", "galat", "गलत"];
  /** "yes", "no" or "" for a short answer. */
  function yesNo(text) {
    const words = String(text || "").toLowerCase().split(/[\s,.;:!?()"'।-]+/).filter(Boolean);
    const yes = words.some(w => YES.includes(w));
    const no = words.some(w => NO.includes(w));
    return yes && !no ? "yes" : no && !yes ? "no" : "";
  }

  return { parse, spell, yesNo, toDigits };
});
