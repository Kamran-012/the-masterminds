"use strict";
/* Refuse sign-up emails that can't receive mail, before Neon Auth sends a code.
 *
 *  1. A typo of a common provider ("kamrangmail.com", "gmial.com", "gmail.con") is refused with a
 *     "Did you mean ...@gmail.com?" suggestion.
 *  2. Otherwise the domain must exist in DNS with mail (MX) records, or an address record, which
 *     mail servers also accept. A domain that doesn't exist is refused.
 *  3. If DNS itself fails or is slow, the email is allowed: a DNS hiccup must not lock people out. */

const dns = require("node:dns").promises;

const COMMON = ["gmail.com", "yahoo.com", "outlook.com", "hotmail.com", "icloud.com", "live.com",
  "ymail.com", "protonmail.com", "proton.me", "rediffmail.com", "msn.com", "aol.com"];
const KNOWN = new Set([...COMMON, "googlemail.com", "outlook.in", "yahoo.co.in", "hotmail.co.uk", "me.com", "mac.com",
  "mail.com", "email.com", "gmx.com", "zoho.com", "yandex.com"]);
// Short names (live, msn, aol) sit one letter away from real domains, so only these are checked for typos.
const TYPO_CHECKED = ["gmail.com", "yahoo.com", "outlook.com", "hotmail.com", "icloud.com", "protonmail.com", "rediffmail.com"];
const LOOKUP_MS = 3000;
const CACHE_MS = 10 * 60 * 1000;
const cache = new Map();

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = keep;
    }
  }
  return row[b.length];
}

function splitEmail(email) {
  const value = String(email || "").trim().toLowerCase();
  const at = value.lastIndexOf("@");
  if (at < 1 || at === value.length - 1) return null;
  return { local: value.slice(0, at), domain: value.slice(at + 1) };
}

/** The common provider this domain is probably a typo of, or null. */
function typoOf(domain) {
  if (!domain || KNOWN.has(domain)) return null;
  for (const good of TYPO_CHECKED) {
    // "kamrangmail.com": letters stuck in front of a provider's name.
    if (domain.endsWith(good) && domain.length > good.length && domain[domain.length - good.length - 1] !== ".") return good;
  }
  const flat = domain.replace(/\./g, "");
  for (const good of TYPO_CHECKED) {
    if (flat === good.replace(/\./g, "")) return good;                  // "gmailcom"
    const limit = good.length >= 9 ? 2 : 1;                             // "gmial.com", "gmail.con", "hotmial.com"
    if (editDistance(domain, good) <= limit) return good;
  }
  return null;
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "ETIMEOUT" })), ms); })])
    .finally(() => clearTimeout(timer));
}

const MISSING = new Set(["ENOTFOUND", "ENODATA", "NXDOMAIN"]);

/** true: can receive mail; false: the domain has no mail or address records; null: DNS couldn't tell. */
async function domainReceivesMail(domain, { resolver = dns, timeoutMs = LOOKUP_MS } = {}) {
  const hit = cache.get(domain);
  if (hit && hit.until > Date.now()) return hit.ok;
  let ok = null;
  try {
    const mx = await withTimeout(resolver.resolveMx(domain), timeoutMs).catch(error => {
      if (MISSING.has(error.code)) return [];
      throw error;
    });
    if (mx.some(record => record && record.exchange && record.exchange !== ".")) ok = true;
    else {
      const a = await withTimeout(resolver.resolve4(domain), timeoutMs).catch(error => {
        if (MISSING.has(error.code)) return [];
        throw error;
      });
      ok = a.length > 0;
    }
  } catch {
    ok = null; // DNS failed or was slow: don't block
  }
  if (ok !== null) cache.set(domain, { ok, until: Date.now() + CACHE_MS });
  return ok;
}

/**
 * { ok: true } or { ok: false, error, suggestion? } for one sign-up email.
 */
async function checkEmail(email, options = {}) {
  const parts = splitEmail(email);
  if (!parts || !/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(parts.domain) || parts.domain.includes("..")) {
    return { ok: false, error: "Enter a valid email address." };
  }
  const typo = typoOf(parts.domain);
  if (typo) {
    const suggestion = parts.local + "@" + typo;
    return { ok: false, suggestion, error: `Check your email address. Did you mean ${suggestion}?` };
  }
  if (KNOWN.has(parts.domain)) return { ok: true };
  if ((await domainReceivesMail(parts.domain, options)) === false) {
    return { ok: false, error: `${parts.domain} can't receive email. Check the address and try again.` };
  }
  return { ok: true };
}

module.exports = { checkEmail, typoOf, domainReceivesMail, editDistance, COMMON };
