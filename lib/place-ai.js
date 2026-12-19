"use strict";
/* Biratnagar place understanding: turns what a caller says or types
 * ("Rani Mandir pachhadi", "ट्राफिक चोकबाट कोशी अस्पताल", "Bhatbhateni ke samne se
 * airport jaib") into coordinates with a confidence score and ranked candidates.
 *
 * Knowledge comes from geo/biratnagar-places.json (every named OpenStreetMap
 * feature, built by scripts/build-biratnagar-places.js) plus the hand-made
 * aliases in lib/biratnagar-landmarks.js. Everything runs in memory: no network,
 * no database, no model calls at request time.
 *
 * Map data © OpenStreetMap contributors, ODbL 1.0. */

const { toLatin } = require("./devanagari");
const { LANDMARKS } = require("./biratnagar-landmarks");

let OSM_DATA = null;
try {
  OSM_DATA = require("../geo/biratnagar-places.json");
} catch {
  OSM_DATA = null; // Resolver still works on the curated list alone.
}

const ATTRIBUTION = "Map data © OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright)";
const MAX_INPUT = 300;

/* ------------------------------ normalizing ------------------------------ */

/** Spelling-level key, before word translations. */
function baseKey(token) {
  let s = String(token || "").toLowerCase();
  if (!s) return "";
  if (/^\d+$/.test(s)) return s;
  s = s.replace(/ksh|x/g, "C").replace(/cch|chh|ch/g, "C").replace(/ck/g, "k").replace(/[cq]/g, "k");
  s = s.replace(/([aeiou])w(?![aeiou])/g, (_, v) => (v === "a" || v === "o" ? "o" : v));
  s = s.replace(/ph/g, "f").replace(/sh/g, "s").replace(/z/g, "j").replace(/^y/, "j").replace(/[vw]/g, "b");
  s = s.replace(/([kgjtdbr])h/g, "$1");
  s = s.replace(/a{2,}/g, "a").replace(/ee|ii|ie/g, "i").replace(/oo|uu/g, "u");
  s = s.replace(/au|ou|ao/g, "o").replace(/ai|ei/g, "e").replace(/([ae])y(?![aeiou])/g, "e");
  s = s.replace(/m(?=[bp])/g, "n");
  s = s.replace(/(.)\1+/g, "$1");
  if (s.length > 3) s = s.replace(/([^aeiou])a$/, "$1");
  if (s.length > 4) s = s.replace(/h$/, "");
  return s.replace(/C/g, "c");
}

// Name words callers say in Nepali/Maithili/Hindi while the map has English (or the reverse).
const TRANSLATIONS = [
  ["eye", "aankha", "ankha", "aakha", "akha", "netra", "chakshu"],
  ["new", "naya", "nayan", "nawa"],
  ["women", "mahila", "nari"],
  ["children", "bal", "balbalika", "bachcha"],
  ["cooperative", "sahakari", "sahkari"],
  ["dental", "dant", "danta"],
  ["red", "rato"],
  ["cross", "kras"],
  ["mill", "mil"],
  ["water", "pani", "khanepani"],
  ["fire", "damkal", "agni"],
  ["court", "adalat"],
  ["prison", "jail", "karagar", "jel"],
  ["post", "hulak"],
  ["bus", "bas"]
];
const TRANSLATE = new Map();
for (const [canon, ...words] of TRANSLATIONS) for (const word of words) TRANSLATE.set(baseKey(word), baseKey(canon));

/** Phonetic key: folds spelling, ASR and Nepali/Maithili/Hindi pronunciation and word variants together. */
function phoneticKey(token) {
  const key = baseKey(token);
  return TRANSLATE.get(key) || key;
}

const skeleton = key => key[0] + key.slice(1).replace(/[aeiou]/g, "");

/** Romanize, lowercase and split into raw tokens. */
function rawTokens(text) {
  return toLatin(String(text ?? "").slice(0, MAX_INPUT))
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/(\d)([a-z])/g, "$1 $2")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

/* ------------------------------- lexicons ------------------------------- */

const keySet = words => new Set(words.map(phoneticKey));
function keyMap(groups) {
  const map = new Map();
  for (const [value, words] of Object.entries(groups)) for (const word of words) map.set(phoneticKey(word), value);
  return map;
}

// Generic place-type words. Same class on both sides counts as a match: "mandir" = "temple" = "than".
const CLASSES = keyMap({
  chowk: ["chowk", "chok", "chauk", "chouk", "chowck", "chock", "chwok", "square", "chauraha", "chouraha", "dobato", "chaubato"],
  mandir: ["mandir", "mandira", "mandil", "mandal", "temple", "than", "thaan", "devasthan", "devalaya", "debalaya", "mandeer", "mandiram"],
  hospital: ["hospital", "haspatal", "aspatal", "asptal", "aspataal", "haspital", "hospitl", "aspatall", "hospitel", "aspital"],
  clinic: ["clinic", "klinik", "polyclinic", "health", "post", "swasthya", "swasthya chauki", "nursing", "diagnostic", "lab"],
  school: ["school", "iskul", "skul", "iskool", "schol", "vidyalaya", "bidyalaya", "vidhyalaya", "bidhyalaya", "vidyalay", "bidyalay", "pathshala", "pathsala", "academy", "akademi"],
  college: ["college", "kalej", "kolej", "colej", "campus", "kyampas", "kampas", "mahavidyalaya", "university", "bishwavidyalaya"],
  road: ["road", "rod", "marg", "sadak", "sarak", "path", "street", "gali", "galli", "lane", "highway", "rajmarg", "line"],
  tole: ["tole", "tol", "tola", "tolee", "basti", "gaun", "gau", "gaon", "village", "colony", "kolony"],
  bazar: ["bazar", "bazaar", "bajar", "bajaar", "market", "hatiya", "haat", "mart", "mall", "supermarket", "complex"],
  bridge: ["pul", "pool", "pull", "bridge", "pulia", "puliya"],
  pond: ["pokhari", "pokhar", "pond", "talau", "taal", "tal", "pokhara"],
  mosque: ["masjid", "mosque", "majid", "masjeed", "idgah", "madrasa"],
  church: ["church", "girja", "girjaghar"],
  gumba: ["gumba", "gompa", "monastery", "bihar", "vihar"],
  park: ["park", "udyan", "udhyan", "garden", "bagaicha"],
  bank: ["bank", "baink", "atm"],
  hotel: ["hotel", "lodge", "resort", "guest", "house", "restaurant", "resturant", "cafe", "bhojanalaya"],
  office: ["office", "karyalaya", "karyalay", "adalat", "court", "municipality", "nagarpalika", "mahanagarpalika", "palika"],
  police: ["police", "prahari", "thana", "chauki"],
  bus: ["busstand", "bustand", "stand", "terminal"],
  pump: ["pump", "petrol", "fuel"],
  mill: ["mill", "mil", "mills", "factory", "udyog", "industries", "industry"],
  stadium: ["stadium", "ground", "maidan", "chaur"],
  shop: ["pasal", "shop", "store", "stores", "traders", "trading", "suppliers", "supplier", "center", "centre", "kendra", "enterprises", "enterprise", "suppliers"]
});

// Place classes implied by an OpenStreetMap category.
const CAT_CLASSES = {
  chowk: ["chowk"], temple: ["mandir"], worship: ["mandir"], hospital: ["hospital", "clinic"], clinic: ["clinic", "hospital"],
  school: ["school"], college: ["college", "school"], road: ["road"], tole: ["tole"], market: ["bazar", "shop"],
  bridge: ["bridge"], pond: ["pond"], mosque: ["mosque"], church: ["church"], gumba: ["gumba", "mandir"], park: ["park"],
  bank: ["bank"], hotel: ["hotel"], food: ["hotel"], office: ["office"], police: ["police", "office"], bus_park: ["bus"],
  fuel: ["pump"], stadium: ["stadium"], shop: ["shop"], pharmacy: ["shop", "clinic"], airport: [], landmark: []
};

// Words that are part of many official names but nobody says: low weight on the alias side.
const ALIAS_NOISE = keySet(["shree", "shri", "sri", "pvt", "ltd", "the", "of", "and", "nepal", "private", "limited",
  "public", "english", "boarding", "secondary", "higher", "primary", "basic", "new", "model", "co", "branch", "office",
  "biratnagar", "morang", "brt", "sec", "h", "s", "p", "ma", "vi", "ni", "a", "mavi", "pra", "u"]);

// Relation words: Nepali, Maithili, Hindi, English (and common ASR spellings).
const RELATIONS = keyMap({
  behind: ["pachhadi", "pachadi", "pachhari", "pachari", "pachhaadi", "pachaadi", "paxadi", "pachhi", "pichhe", "piche", "peeche",
    "peechhe", "pichhu", "pachhu", "pachha", "pachhan", "pachhuari", "behind", "back", "backside", "pichhadi", "pacchi"],
  front: ["agadi", "agaadi", "aghadi", "aghi", "aagadi", "aage", "aagu", "agu", "samne", "saamne", "samane", "saamane", "front",
    "infront", "agari", "aghaari"],
  opposite: ["opposite", "oposite", "opposit", "samunne", "samunna", "pari", "paari", "wari", "ulta", "across"],
  near: ["najik", "najjik", "nazik", "nijik", "najek", "nera", "nerai", "ner", "paas", "pass", "near", "nearby", "nearest", "next",
    "beside", "besides", "side", "lag", "lagme", "lage", "lagai", "bagal", "bagalme", "chheu", "chheuma", "chhewa", "kinara",
    "kinar", "around", "aaspas", "aaspaas", "close", "tira", "taraf", "patti", "patti"],
  inside: ["bhitra", "bhitri", "andar", "inside", "bich", "bichma", "beech", "within", "bhitar"],
  corner: ["mod", "modh", "mor", "kuna", "kona", "corner", "turning", "ghumti", "ghumtima", "mode", "moda"],
  gate: ["gate", "get", "dhoka", "dhokha", "entrance", "main gate"]
});
const SIDES = keyMap({ left: ["left", "baya", "bayan", "baayan", "debre", "debre tira"], right: ["right", "dayan", "dayaan", "dahine", "daine", "dahina"] });

const SRC_POST = keySet(["bata", "baata", "bat", "dekhi", "dekhin", "dekhee", "se", "sey", "san", "sa", "s", "batta"]);
const SRC_PRE = keySet(["from", "frm"]);
const DST_POST = keySet(["samma", "sama", "tak", "takk", "dhari", "jana", "janu", "jane", "jaanu", "jaane", "janchu", "jaanchu",
  "jaib", "jayeb", "jaaib", "jebai", "jaibai", "jaenge", "jaunga", "jana chha", "pugnu", "pugne", "pugaidinus", "pugaunu",
  "puryaidinus", "puryaunu", "chhodnu", "chhodidinus", "chhodi", "drop", "lagi", "dropping"]);
const DST_PRE = keySet(["to", "till", "upto", "untill", "until", "towards"]);
// Words that join with a following "to" ("next to", "close to", "opposite to"), so that "to" is not a destination marker.
const TO_JOINS = keySet(["next", "close", "near", "opposite", "oposite", "beside", "adjacent", "right", "left", "closer", "nearer"]);
const PICKUP_HINT = keySet(["chhu", "chu", "xu", "chhi", "chhee", "basya", "baseko", "ubhiyeko", "ubhieko", "khada", "pickup", "pikap", "location", "yaha", "yahan", "ahan"]);

const STOP = keySet([
  // Nepali
  "ma", "ko", "ki", "ka", "le", "lai", "ho", "chha", "cha", "chhan", "chhau", "chau", "hajur", "dai", "didi", "bhai", "bahini", "ji",
  "mero", "hamro", "malai", "tapai", "tapain", "yo", "tyo", "yei", "tei", "ta", "nai", "ni", "na", "haina", "ali", "alikati", "thik",
  "ani", "ra", "ek", "euta", "auta", "garnus", "garnu", "gardinus", "gari", "pathaunus", "pathaidinus", "chahiyo", "chaiyo", "chahincha",
  "aaunus", "aunus", "aau", "bolnus", "bhannu", "bhaneko", "bhanne", "thau", "tham", "ghar", "area", "wala", "wali", "vala", "tira ko",
  "pugera", "gaera", "bhayeko", "bhako", "parne", "pardaina", "ahile", "aile", "chito", "bistarai", "kripaya", "dhanyabad", "namaste",
  "hello", "halo", "hey", "ok", "okay", "la", "hai", "hunchha", "huncha", "sake", "sakincha", "kun", "kaha", "kata", "hola", "rahecha",
  "bhitra", "dekhi ko", "uta", "yata", "tyaha", "tyata", "yata tira", "gadi", "bike", "taxi", "auto", "car", "scooty", "ride",
  "riksa", "rickshaw", "tempo", "bolaunus", "lina", "lin", "linu", "lina aaunus", "ma chhu", "mai", "maile", "hami", "hamilai",
  // Maithili / Hindi
  "hum", "ham", "hamra", "hamar", "hamro", "apne", "ahan", "achhi", "chhai", "aichh", "aichhi", "ke", "k", "me", "mein", "mai",
  "hai", "hain", "hu", "hoon", "bhaiya", "rahe", "raha", "rahi", "chal", "chalu", "chaliye", "jaldi", "mujhe", "humko", "hamke",
  "ekar", "okar", "kakhan", "kaha", "jo", "wo", "ye", "aur", "par", "pe", "per", "wala",
  // English
  "the", "a", "an", "in", "at", "of", "on", "is", "am", "are", "i", "me", "my", "we", "our", "want", "wanna", "go", "going", "need",
  "please", "plz", "pls", "come", "pick", "up", "drop", "place", "address", "here", "there", "um", "uh", "uhh", "hmm", "sir",
  "madam", "brother", "sister", "can", "you", "take", "book", "booking", "lagnus", "laijanus", "laijanu", "laijanuhos", "puryaunus", "puryaidinus", "pahuncha", "pahunchaa",
  "pahunchai", "pahunchadinus", "dijiye", "dinus", "dinuhos", "zara", "jara", "ekdam", "quickly", "fast", "urgent", "gali", "kurdai",
  "kurirako", "ubhiyeko", "basirako", "bhejnus", "bhejdinus", "bhejo", "bhejiye", "baje", "bajey", "bajeko", "am", "and", "just", "it", "its", "this", "that",
  "hi", "send", "get", "sathi", "saathi", "friend", "call", "would", "like", "for", "now", "today", "tonight", "morning", "evening", "pm", "clock", "oclock"
]);
// Names of places well outside Biratnagar. A request that names one is not matched to a local look-alike.
const OUTSIDE = keySet(["kathmandu", "ktm", "kathmando", "thamel", "pokhara", "pokhra", "lakeside", "lalitpur", "patan", "bhaktapur",
  "chitwan", "chitawan", "narayangadh", "narayanghat", "bharatpur", "janakpur", "butwal", "birgunj", "hetauda", "nepalgunj",
  "dhangadhi", "kakarbhitta", "kakadbhitta", "damak", "birtamod", "ilam", "bhadrapur", "rajbiraj", "lahan", "delhi", "kolkata",
  "calcutta", "patna", "purnia", "siliguri", "tribhuvan"]);
// "lagi" (for) and "drop" mark destinations; keep them out of STOP so the segmenter sees them.
for (const word of ["drop", "lagi"]) STOP.delete(phoneticKey(word));

const WARD_WORDS = keySet(["ward", "wada", "wadaa", "vada", "bada", "wd", "wodaa", "woda", "bard", "vard"]);
const NUMBER_MARK = keySet(["no", "number", "nambar", "nam", "nan", "num", "nr", "n", "nmbr", "numbar"]);
const NUMBER_WORDS = new Map([
  ["ek", 1], ["one", 1], ["dui", 2], ["two", 2], ["tin", 3], ["teen", 3], ["three", 3], ["char", 4], ["chaar", 4], ["four", 4],
  ["panch", 5], ["paanch", 5], ["five", 5], ["chha", 6], ["six", 6], ["saat", 7], ["sat", 7], ["seven", 7], ["aath", 8], ["ath", 8],
  ["eight", 8], ["nau", 9], ["nine", 9], ["das", 10], ["ten", 10], ["eghara", 11], ["eleven", 11], ["bahra", 12], ["barha", 12],
  ["twelve", 12], ["tehra", 13], ["terha", 13], ["thirteen", 13], ["chaudha", 14], ["fourteen", 14], ["pandhra", 15], ["fifteen", 15],
  ["sorha", 16], ["sohra", 16], ["sixteen", 16], ["satra", 17], ["seventeen", 17], ["athara", 18], ["eighteen", 18],
  ["unnais", 19], ["unais", 19], ["nineteen", 19]
].map(([word, n]) => [phoneticKey(word), n]));
const CITY_KEY = phoneticKey("biratnagar");

/* ------------------------------ fuzzy match ------------------------------ */

/** Optimal string alignment distance with an early exit above max. */
function osa(a, b, max) {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > max) return max + 1;
  let prev2 = null;
  let prev = Array.from({ length: lb + 1 }, (_, j) => j);
  for (let i = 1; i <= la; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[lb];
}

const allowedEdits = len => (len <= 3 ? 0 : len <= 5 ? 1 : len <= 8 ? 2 : 3);

/** Similarity of two phonetic keys in [0, 1]; 0 when too different to be the same word. */
function keySimilarity(a, b) {
  if (a === b) return 1;
  if (!a || !b || /^\d/.test(a) || /^\d/.test(b)) return 0;
  const shorter = Math.min(a.length, b.length);
  const max = allowedEdits(shorter);
  // Speech recognition rarely gets the first sound wrong: "Sani" is not "Rani".
  const firstPenalty = a[0] === b[0] ? 0 : 0.08;
  if (max > 0) {
    const d = osa(a, b, max);
    if (d <= max) return Math.max(0.68, 1 - d / Math.max(a.length, b.length) - (d > 1 ? 0.05 : 0)) - firstPenalty;
  }
  if (shorter >= 4 && skeleton(a) === skeleton(b)) return 0.72 - firstPenalty;
  if (shorter >= 5 && (a.startsWith(b) || b.startsWith(a)) && shorter / Math.max(a.length, b.length) >= 0.6) return 0.72;
  return 0;
}

/* -------------------------------- the index -------------------------------- */

const CURATED_PRIOR = { 3: 1, 2: 0.75, 1: 0.5 };
const CAT_PRIOR = {
  airport: 1, hospital: 0.8, bus_park: 0.8, chowk: 0.8, college: 0.7, tole: 0.7, temple: 0.6, mosque: 0.6, market: 0.6,
  stadium: 0.6, city: 0.55, church: 0.5, gumba: 0.5, school: 0.5, park: 0.5, police: 0.5, bridge: 0.5, office: 0.45,
  hotel: 0.45, road: 0.45, clinic: 0.45, landmark: 0.45, worship: 0.5, station: 0.5, bank: 0.4, fuel: 0.4, cinema: 0.45,
  pond: 0.35, bus_stop: 0.35, pharmacy: 0.3, food: 0.3, river: 0.3, shop: 0.25, building: 0.25, amenity: 0.3,
  leisure: 0.3, area: 0.3, other: 0.2, ward: 0.5
};
// OSM categories a curated entry of each kind may be linked to.
const LINK_CATS = {
  landmark: new Set(["chowk", "temple", "worship", "mosque", "church", "gumba", "hospital", "clinic", "college", "school", "market",
    "bus_park", "stadium", "park", "office", "police", "landmark", "building", "hotel", "cinema", "station", "airport", "amenity", "other", "area"]),
  area: new Set(["tole", "chowk", "city", "area", "landmark", "other"]),
  road: new Set(["road"]),
  airport: new Set(["airport"])
};
const RADIUS = { road: 400, river: 500, tole: 400, city: 1500, area: 300, ward: 900, airport: 300, college: 150, hospital: 120, stadium: 150, market: 120 };

function metres(a, b) {
  const toRad = deg => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h))));
}

const nameKey = text => rawTokens(text).map(phoneticKey).join(" ");

function aliasTokens(text) {
  return rawTokens(text).map(raw => {
    const key = phoneticKey(raw);
    return { raw, key, cls: CLASSES.get(key) || null, noise: ALIAS_NOISE.has(key) };
  });
}

let INDEX = null;

function buildIndex(osmData = OSM_DATA, landmarks = LANDMARKS) {
  const started = Date.now();
  const places = [];
  const osmPlaces = (osmData?.places || []).map(p => ({
    id: p.id, osmId: p.id, name: p.name, ne: p.ne || null, neAuto: p.neAuto || null, roman: p.roman || null,
    alt: p.alt || [], cat: p.cat || "other", tag: p.tag || "", lat: p.lat, lng: p.lng, pts: p.pts || null,
    ward: p.ward || null, area: p.area || "Biratnagar", source: "osm", approx: false, importance: 0, extra: []
  }));
  const osmByKey = new Map();
  for (const p of osmPlaces) {
    for (const text of [p.name, p.ne, p.roman, ...p.alt].filter(Boolean)) {
      const key = nameKey(text);
      if (!osmByKey.has(key)) osmByKey.set(key, []);
      osmByKey.get(key).push(p);
    }
  }
  // Curated landmarks: attach to the matching OSM feature (OSM coordinates win over estimates).
  // Exact name first; otherwise score the curated names against an OSM-only index, because local
  // names differ from mapped ones ("Biratnagar Bus Park" vs "Biratnagar Buspark") and hand
  // estimates can be kilometres off.
  const verified = [];
  const osmOnly = landmarks.length && osmPlaces.length ? buildIndex(osmData, []) : null;
  for (const lm of landmarks) {
    const keys = new Set([lm.name, lm.ne, ...lm.aliases].filter(Boolean).map(nameKey));
    let best = null;
    for (const key of keys) {
      for (const p of osmByKey.get(key) || []) {
        const d = metres(lm, p);
        const limit = lm.approx ? 5000 : 1500;
        if (d <= limit && (!best || d < best.d)) best = { p, d };
      }
    }
    if (!best && osmOnly) {
      const fits = LINK_CATS[lm.kind] || LINK_CATS.landmark;
      // A type word in the curated name ("Mandir", "Chowk") must match the mapped feature's type.
      const wanted = glueClassWords(rawTokens(lm.name).map(raw => ({ raw, key: phoneticKey(raw) })), osmOnly)
        .map(t => CLASSES.get(t.key)).filter(Boolean);
      for (const text of [lm.name, ...lm.aliases.filter(a => !/[\u0900-\u097F]/.test(a)).slice(0, 4)]) {
        const content = rawTokens(text).map(raw => ({ raw, key: phoneticKey(raw), role: "word" }));
        // The OSM name must explain the whole curated name; extra official words are fine.
        // Every distinctive word must be (nearly) spelled the same: "Rani" is not "Sani".
        const distinct = glueClassWords(content, osmOnly).filter(t => !CLASSES.has(t.key) && !ALIAS_NOISE.has(t.key));
        const ranked = rankPlaces(osmOnly, content)
          .filter(r => fits.has(r.place.cat) && wanted.every(c => r.place.classes.has(c) || (c === "college" && /medical/i.test(lm.name) && r.place.classes.has("hospital"))) &&
            (r.raw >= 0.85 || (r.queryCov >= 0.85 && r.aliasCov >= 0.55)) &&
            distinct.every(t => r.place.aliases.some(a => a.tokens.some(at => keySimilarity(at.key, t.key) >= 0.9))));
        if (!ranked.length) continue;
        // Among near-equal matches take the one closest to the estimate.
        const top = ranked[0].raw;
        const close = ranked.filter(r => r.raw >= top - 0.05);
        const pick = close.map(r => ({ p: osmPlaces[r.place.idx], d: metres(lm, r.place) })).sort((a, b) => a.d - b.d)[0];
        // Far moves only for a name that exists once on the map; roads and repeated names stay local.
        const limit = lm.kind === "road" ? 1500 : close.length === 1 && close[0].queryCov >= 0.85 ? 12000 : 4000;
        if (pick && pick.d <= limit && (!best || pick.d < best.d)) best = pick;
      }
    }
    if (best && best.p.curatedName) best = null; // one OSM feature, one curated entry
    if (best) {
      const p = best.p;
      p.curatedName = lm.name;
      p.name = lm.name;
      p.ne = p.ne || lm.ne;
      if (p.ne) p.neAuto = null;
      p.extra.push(...lm.aliases, lm.name, lm.ne);
      p.importance = Math.max(p.importance, lm.importance || 1);
      // The mapped coordinate wins even over "exact" hand values: Birat Medical was 10 km off.
      p.source = "osm+curated";
      verified.push({ name: lm.name, osmId: p.osmId, movedM: best.d });
    } else {
      places.push({
        id: "c:" + nameKey(lm.name).replace(/ /g, "-"), osmId: null, name: lm.name, ne: lm.ne || null, neAuto: null, roman: null,
        alt: [], cat: lm.kind === "airport" ? "airport" : lm.kind === "road" ? "road" : lm.kind === "area" ? "tole" : "landmark",
        tag: "", lat: lm.lat, lng: lm.lng, pts: null, ward: null, area: lm.area || "Biratnagar", source: "curated",
        approx: Boolean(lm.approx), importance: lm.importance || 1, extra: [...lm.aliases]
      });
    }
  }
  places.push(...osmPlaces);

  // Aliases and token postings.
  const vocab = new Map(); // key -> { df, postings: [placeIdx] }
  places.forEach((place, idx) => {
    place.idx = idx;
    const texts = new Set([place.name, place.ne, place.roman, ...place.alt, ...place.extra].filter(Boolean));
    place.aliases = [];
    const seen = new Set();
    for (const text of texts) {
      const tokens = aliasTokens(text);
      if (!tokens.length) continue;
      const sig = tokens.map(t => t.key).join(" ");
      if (seen.has(sig)) continue;
      seen.add(sig);
      place.aliases.push({ text, tokens });
      // Glued variant of a two-word name ("Bar Gachhi" -> "bargachhi", "Bus Park" -> "buspark").
      if (tokens.length === 2 && !tokens[0].noise && !tokens[1].noise && !tokens[0].cls) {
        const raw = tokens[0].raw + tokens[1].raw;
        const key = phoneticKey(raw);
        if (!seen.has(key)) {
          seen.add(key);
          place.aliases.push({ text: raw, tokens: [{ raw, key, cls: CLASSES.get(key) || null, noise: false }] });
        }
      }
    }
    place.classes = new Set(CAT_CLASSES[place.cat] || []);
    for (const alias of place.aliases) for (const t of alias.tokens) if (t.cls) place.classes.add(t.cls);
    const keys = new Set();
    for (const alias of place.aliases) {
      for (const t of alias.tokens) if (!t.cls) keys.add(t.key);
      // Glued forms ("buspark", "bargachhi") so a joined or split spelling still finds the place.
      for (let i = 0; i + 1 < alias.tokens.length; i++) keys.add(alias.tokens[i].key + alias.tokens[i + 1].key);
    }
    for (const key of keys) {
      if (!vocab.has(key)) vocab.set(key, { df: 0, postings: [] });
      const entry = vocab.get(key);
      entry.df++;
      entry.postings.push(idx);
    }
    place.prior = Math.max(CURATED_PRIOR[place.importance] || 0, CAT_PRIOR[place.cat] ?? 0.2);
  });

  const N = Math.max(1, places.length);
  const idfWeight = key => {
    const df = vocab.get(key)?.df || 1;
    return 0.5 + Math.min(1, Math.log(1 + N / df) / Math.log(1 + N));
  };
  const byLength = new Map();
  const bySkeleton = new Map();
  for (const key of vocab.keys()) {
    if (!byLength.has(key.length)) byLength.set(key.length, []);
    byLength.get(key.length).push(key);
    if (key.length >= 4) {
      const sk = skeleton(key);
      if (!bySkeleton.has(sk)) bySkeleton.set(sk, []);
      bySkeleton.get(sk).push(key);
    }
  }

  // Major landmarks for labels ("near Traffic Chowk") and unique booking names.
  const majors = places.filter(p => p.importance >= 2);
  for (const place of places) {
    let nearest = null;
    for (const major of majors) {
      if (major === place) continue;
      const d = metres(place, major);
      if (d < 2500 && (!nearest || d < nearest.d)) nearest = { name: major.name, d };
    }
    place.nearMajor = nearest;
  }
  const nameCount = new Map();
  for (const place of places) nameCount.set(nameKey(place.name), (nameCount.get(nameKey(place.name)) || 0) + 1);
  const usedBookingNames = new Set();
  for (const place of places.slice().sort((a, b) => b.prior - a.prior)) {
    let booking = place.name;
    if (nameCount.get(nameKey(place.name)) > 1 && !(place.importance >= 2)) {
      booking = place.nearMajor ? `${place.name} near ${place.nearMajor.name}` : place.ward ? `${place.name}, Ward ${place.ward}` : `${place.name}, ${place.area}`;
    }
    if (usedBookingNames.has(nameKey(booking))) booking = `${booking} (${place.osmId || place.id})`;
    usedBookingNames.add(nameKey(booking));
    place.bookingName = booking;
  }

  const phraseFirst = new Map(); // first token key -> [token key sequences] for multi-word names
  for (const place of places) {
    for (const alias of place.aliases) {
      if (alias.tokens.length < 2) continue;
      const seq = alias.tokens.map(t => t.key);
      if (!phraseFirst.has(seq[0])) phraseFirst.set(seq[0], []);
      phraseFirst.get(seq[0]).push(seq);
    }
  }

  const wards = (osmData?.wards || []).map(w => ({ ward: w.ward, name: w.name, lat: w.lat, lng: w.lng }));
  return {
    places, vocab, byLength, bySkeleton, idfWeight, phraseFirst, wards, verified,
    fuzzyCache: new Map(),
    meta: {
      places: places.length,
      osmPlaces: osmPlaces.length,
      curated: landmarks.length,
      curatedVerified: verified.length,
      wards: wards.length,
      osmTimestamp: osmData?.osmTimestamp || null,
      generatedAt: osmData?.generatedAt || null,
      buildMs: Date.now() - started
    }
  };
}

function index() {
  if (!INDEX) INDEX = buildIndex();
  return INDEX;
}

/** Vocabulary keys similar to a query key, with similarity. */
function fuzzyLookup(ix, key) {
  if (ix.fuzzyCache.has(key)) return ix.fuzzyCache.get(key);
  const out = [];
  if (ix.vocab.has(key)) out.push([key, 1]);
  if (key.length >= 4 && !/^\d/.test(key)) {
    const max = allowedEdits(key.length);
    for (let len = key.length - max; len <= key.length + max + 3; len++) {
      for (const cand of ix.byLength.get(len) || []) {
        if (cand === key) continue;
        const sim = keySimilarity(key, cand);
        if (sim >= 0.68) out.push([cand, sim]);
      }
    }
    for (const cand of ix.bySkeleton.get(skeleton(key)) || []) {
      if (cand !== key && !out.some(([k]) => k === cand)) out.push([cand, 0.8]);
    }
  }
  out.sort((a, b) => b[1] - a[1]);
  const result = out.slice(0, 40);
  if (ix.fuzzyCache.size > 20000) ix.fuzzyCache.clear();
  ix.fuzzyCache.set(key, result);
  return result;
}

/* ------------------------------ query parsing ------------------------------ */

/* Split glued postpositions: "chokbata" -> "chok bata", "mandirpachhadi" -> "mandir pachhadi". */
const GLUED = ["pachhadi", "pachadi", "agadi", "najik", "samma", "dekhi", "bata", "bat", "tira", "ma", "ko", "le", "nera", "sanga", "tak", "se", "me", "ke", "bhitra"];
function splitGlued(ix, raw) {
  const key = phoneticKey(raw);
  if (ix.vocab.has(key) || STOP.has(key) || RELATIONS.has(key) || CLASSES.has(key) || raw.length < 5) return [raw];
  for (const suffix of GLUED) {
    if (raw.length - suffix.length < 3 || !raw.endsWith(suffix)) continue;
    const head = raw.slice(0, -suffix.length);
    const headKey = phoneticKey(head);
    if (ix.vocab.has(headKey) || CLASSES.has(headKey) || RELATIONS.has(headKey) || fuzzyLookup(ix, headKey).some(([, s]) => s >= 0.85)) return [head, suffix];
  }
  return [raw];
}

const CLAUSE_BREAK = /[,;|\u0964\u0965\n]+|[.?!]+(?=\s|$)/;

function tokenize(ix, text) {
  const tokens = [];
  // Commas, the danda and sentence ends separate clauses: "Kali Mandir najik, Bus Park janu chha".
  const clauses = String(text ?? "").slice(0, MAX_INPUT).split(CLAUSE_BREAK);
  clauses.forEach((clause, c) => {
    if (c && tokens.length && tokens[tokens.length - 1].role !== "break") tokens.push({ raw: ",", key: "", role: "break" });
    for (const raw of rawTokens(clause)) for (const part of splitGlued(ix, raw)) tokens.push({ raw: part, key: phoneticKey(part) });
  });
  // Protect multi-word names ("Jana Kalyan School") from being read as markers or filler.
  for (let i = 0; i < tokens.length; i++) {
    for (const seq of ix.phraseFirst.get(tokens[i].key) || []) {
      if (seq.length > tokens.length - i) continue;
      if (seq.every((k, j) => tokens[i + j].key === k)) for (let j = 0; j < seq.length; j++) tokens[i + j].protected = true;
    }
  }
  return tokens;
}

function labelTokens(tokens) {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.role === "break") continue;
    if (t.protected) { t.role = "word"; continue; }
    const prev = tokens[i - 1];
    if (SRC_POST.has(t.key)) t.role = "src_post";
    else if (SRC_PRE.has(t.key)) t.role = "src_pre";
    else if (DST_POST.has(t.key)) t.role = "dst_post";
    else if (DST_PRE.has(t.key) && !(prev && TO_JOINS.has(prev.key))) t.role = "dst_pre";
    else t.role = "word";
  }
  // "s"/"sa"/"san" only mean "from" right after a word (Maithili "Traffic s"), never at the start.
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].role === "src_post" && ["s", "sa", "san"].includes(tokens[i].key) && (i === 0 || tokens[i - 1].role !== "word")) tokens[i].role = "word";
  }
  return tokens;
}

/** Split an utterance into pickup / destination / unlabeled segments. */
function segment(tokens) {
  const segments = [];
  let current = [];
  let pending = null;
  const flush = label => {
    const words = current.filter(t => t.role === "word");
    // A clause of filler only ("... janu chha") is not a place.
    if (words.some(t => t.protected || !STOP.has(t.key))) segments.push({ label: label || pending || null, tokens: words });
    current = [];
    pending = null;
  };
  const hasSource = tokens.some(t => t.role === "src_post" || t.role === "src_pre");
  tokens.forEach((t, i) => {
    t.hintSplit = !hasSource && !t.protected && PICKUP_HINT.has(t.key) &&
      tokens.slice(i + 1).some(u => u.role === "dst_post" || u.role === "dst_pre");
  });
  for (const t of tokens) {
    if (t.hintSplit) flush("pickup");
    else if (t.role === "src_post") flush("pickup");
    else if (t.role === "dst_post") flush("destination");
    else if (t.role === "src_pre") { flush(); pending = "pickup"; }
    else if (t.role === "dst_pre") { flush(pending === "pickup" ? "pickup" : null); pending = "destination"; }
    else if (t.role === "break") flush();
    else current.push(t);
  }
  // "tira" (towards) marks a destination only when the caller also said where from.
  if (hasSource && current.length && current[current.length - 1].key === phoneticKey("tira")) {
    current.pop();
    flush("destination");
  }
  flush();
  const labeled = segments.filter(s => s.label);
  if (labeled.length) {
    const hasPickup = labeled.some(s => s.label === "pickup");
    const hasDest = labeled.some(s => s.label === "destination");
    for (const s of segments) if (!s.label) s.label = hasPickup && !hasDest ? "destination" : hasDest && !hasPickup ? "pickup" : null;
  }
  return segments;
}

const TIME_AFTER = keySet(["baje", "bajey", "bajeko", "pm", "am", "oclock", "bje"]);

/** Pull relation, side, ward and filler words out of one segment. */
function analyse(tokens) {
  const content = [];
  let relation = null;
  let side = null;
  let ward = null;
  let pickupHint = false;
  const splitAt = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.protected) { content.push(t); continue; }
    // Ward: "ward 5", "wada no 5", "वडा नं ५", "5 number ward", "biratnagar 5"
    if (WARD_WORDS.has(t.key)) {
      let j = i + 1;
      while (tokens[j] && NUMBER_MARK.has(tokens[j].key)) j++;
      const n = tokens[j] && (/^\d{1,2}$/.test(tokens[j].key) ? Number(tokens[j].key) : NUMBER_WORDS.get(tokens[j].key));
      if (n) { ward = n; i = j; continue; }
      let k = content.length - 1;
      while (k >= 0 && NUMBER_MARK.has(content[k].key)) k--;
      const back = content[k] && (/^\d{1,2}$/.test(content[k].key) ? Number(content[k].key) : NUMBER_WORDS.get(content[k].key));
      if (back) { ward = back; content.splice(k); continue; }
    }
    if (t.key === CITY_KEY && tokens[i + 1] && /^\d{1,2}$/.test(tokens[i + 1].key)) { ward = Number(tokens[i + 1].key); i++; continue; }
    if (RELATIONS.has(t.key)) {
      if (!relation) relation = { type: RELATIONS.get(t.key), word: t.raw };
      splitAt.push(content.length);
      continue;
    }
    if (SIDES.has(t.key)) { side = SIDES.get(t.key); continue; }
    // Times are not places: "at 5", "5 baje", "5 pm".
    if (/^\d{1,2}$/.test(t.key) && (TIME_AFTER.has(tokens[i + 1]?.key) || tokens[i - 1]?.key === "at")) continue;
    if (PICKUP_HINT.has(t.key)) { pickupHint = true; continue; }
    if (STOP.has(t.key) || t.role !== "word") continue;
    content.push(t);
  }
  if (relation && side) relation.side = side;
  // Content on both sides of a relation word: "Traffic Chowk najik ko Shiva Mandir".
  const cut = splitAt.find(at => at > 0 && at < content.length);
  const parts = cut ? { anchor: content.slice(0, cut), target: content.slice(cut) } : null;
  return { content, relation, ward, pickupHint, parts };
}

/* -------------------------------- scoring -------------------------------- */

function queryUnits(ix, content) {
  return content.map(t => {
    const cls = CLASSES.get(t.key) || null;
    const matches = cls ? [] : fuzzyLookup(ix, t.key);
    const known = cls || matches.length;
    // unknown: a longer word the map does not know at all ("Thamel", "rukh"); see scoreAlias.
    const unknown = !cls && !known && t.raw.length >= 4;
    return { ...t, cls, matches, unknown, weight: cls ? 0.3 : known ? ix.idfWeight(matches[0][0]) * (matches[0][1] < 1 ? 0.95 : 1) : 0.5 };
  });
}

function scoreAlias(ix, place, alias, units) {
  const used = new Set();
  let aliasTotal = 0;
  let aliasHit = 0;
  let distinctTotal = 0;
  let distinctHit = 0;
  const tokens = alias.tokens;
  for (let j = 0; j < tokens.length; j++) {
    const a = tokens[j];
    const w = a.cls ? 0.3 : a.noise ? 0.05 : ix.idfWeight(a.key);
    aliasTotal += w;
    if (!a.cls && !a.noise) distinctTotal += w;
    let best = 0;
    let bestUse = null;
    for (let i = 0; i < units.length; i++) {
      if (used.has(i)) continue;
      const q = units[i];
      let sim = 0;
      if (a.cls || q.cls) sim = a.cls && a.cls === q.cls ? 1 : 0;
      else sim = keySimilarity(a.key, q.key);
      // Split vs glued spelling: query "bus park" against "buspark", or "bargachhi" against "bar gachhi".
      if (sim < 0.9 && i + 1 < units.length && !used.has(i + 1) && !q.cls && !units[i + 1].cls) {
        const joined = keySimilarity(a.key, q.key + units[i + 1].key);
        if (joined > sim) { sim = joined; if (sim >= 0.68) { if (sim > best) { best = sim; bestUse = [i, i + 1]; } continue; } }
      }
      if (sim >= 0.68 && sim > best) { best = sim; bestUse = [i]; }
    }
    if (bestUse) {
      for (const i of bestUse) used.add(i);
      aliasHit += w * best;
      if (!a.cls && !a.noise) distinctHit += w * best;
    }
  }
  if (!aliasTotal) return null;
  let queryTotal = 0;
  let queryHit = 0;
  let unmatchedClass = false;
  // When the caller said the whole name, unknown extra words are most likely filler ("lagnus").
  // When only part of the name matched, an unknown word is a sign they mean another place
  // ("thulo rukh" is not "Thulo Mill Chowk"), so it weighs like a mid-frequency word.
  const fullName = aliasHit / aliasTotal >= 0.95;
  units.forEach((q, i) => {
    const weight = q.unknown && !fullName ? 1.0 : q.weight;
    queryTotal += weight;
    if (used.has(i)) queryHit += weight;
    else if (q.cls && place.classes.has(q.cls)) queryHit += q.weight; // "Koshi hospital" vs place "Koshi" tagged hospital
    else if (q.cls) unmatchedClass = true;
  });
  const aliasCov = aliasHit / aliasTotal;
  const queryCov = queryTotal ? queryHit / queryTotal : 0;
  // Callers drop official words ("RamLal", "Higher Secondary") but rarely add wrong ones,
  // so words the caller said that this name does not explain cost more than unsaid name words.
  let score = (0.55 + 0.45 * aliasCov) * Math.pow(queryCov, 1.2);
  if (unmatchedClass) score *= 0.7;
  if (distinctTotal > 0 && distinctHit === 0) score *= 0.3;
  if (distinctTotal > 0 && distinctHit / distinctTotal < 0.5) score *= 0.85;
  return { score, matched: alias.text, aliasCov, queryCov };
}

function glueClassWords(content, ix = null) {
  const out = [];
  for (let i = 0; i < content.length; i++) {
    const next = content[i + 1];
    const joined = next ? content[i].key + next.key : "";
    const knownGlued = ix && CLASSES.has(next?.key) && ix.vocab.has(joined) && !ix.vocab.has(content[i].key);
    if (next && !CLASSES.has(content[i].key) && (CLASSES.has(joined) || knownGlued)) {
      out.push({ ...content[i], raw: content[i].raw + next.raw, key: content[i].key + next.key });
      i++;
    } else out.push(content[i]);
  }
  return out;
}

function rankPlaces(ix, content, options = {}) {
  const units = queryUnits(ix, glueClassWords(content, ix));
  if (!units.length) return [];
  const candidateIdx = new Set();
  const distinct = units.filter(u => !u.cls);
  for (const u of distinct) for (const [key] of u.matches) for (const idx of ix.vocab.get(key)?.postings || []) candidateIdx.add(idx);
  for (let i = 0; i + 1 < distinct.length; i++) {
    for (const [key] of fuzzyLookup(ix, distinct[i].key + distinct[i + 1].key)) for (const idx of ix.vocab.get(key)?.postings || []) candidateIdx.add(idx);
  }
  const exact = new Set();
  if (!distinct.length) {
    // Only generic words ("mandir", "hospital"): candidates are places of that type; caller will be asked to narrow it.
    const classes = new Set(units.map(u => u.cls));
    ix.places.forEach(p => { if ([...classes].some(c => p.classes.has(c)) && p.importance >= 1) candidateIdx.add(p.idx); });
    // ...unless the words are a whole place name, like "Mal Pokhari" (both words read as types).
    const seq = content.map(t => t.key).join(" ");
    if (content.length >= 2) ix.places.forEach(p => {
      if (p.aliases.some(a => a.tokens.length === content.length && a.tokens.map(x => x.key).join(" ") === seq)) { candidateIdx.add(p.idx); exact.add(p.idx); }
    });
  }
  // Retrieval from Postgres hands over its own candidate set (and learned points).
  const pool = options.only ? [...options.only].map(idx => ix.places[idx]).filter(Boolean) : [...candidateIdx].map(idx => ix.places[idx]);
  if (options.extraPlaces) pool.push(...options.extraPlaces);
  const results = [];
  for (const place of pool) {
    let best = null;
    for (const alias of place.aliases) {
      const s = scoreAlias(ix, place, alias, units);
      if (s && (!best || s.score > best.score)) best = s;
    }
    if (!best || best.score < 0.2) continue;
    let rank = best.score * (0.9 + 0.1 * place.prior);
    if (place.trips) rank *= 1 + Math.min(0.1, 0.03 * place.trips); // confirmed by finished trips
    if (!distinct.length && !exact.has(place.idx)) rank = Math.min(rank, 0.45);
    if (options.ward && place.ward) rank *= place.ward === options.ward ? 1.06 : 0.6;
    if (options.anchor) {
      const d = metres(options.anchor, place);
      rank *= d < 800 ? 1.12 : d < 2000 ? 1.0 : 0.85;
    } else if (options.near) {
      const d = metres(options.near, place);
      rank *= d < 1000 ? 1.08 : d < 3000 ? 1.03 : d > 8000 ? 0.92 : 1;
    }
    results.push({ place, score: rank, raw: best.score, aliasCov: best.aliasCov, queryCov: best.queryCov, matched: best.matched });
  }
  results.sort((a, b) => b.score - a.score || b.place.prior - a.place.prior);
  for (const r of results) r.score = Math.min(1, r.score);
  // Collapse the same place mapped twice (same name within 250 m).
  const out = [];
  for (const r of results) {
    if (out.some(o => nameKey(o.place.name) === nameKey(r.place.name) && metres(o.place, r.place) < 250)) continue;
    out.push(r);
    if (out.length >= 25) break;
  }
  return out;
}

/* ------------------------------ resolution ------------------------------ */

function labelOf(place) {
  const bits = [];
  if (place.ward) bits.push(`Ward ${place.ward}`);
  else if (place.area && place.area !== "Biratnagar" && !/biratnagar/i.test(place.area)) bits.push(place.area);
  if (place.nearMajor && nameKey(place.nearMajor.name) !== nameKey(place.name)) bits.push(`near ${place.nearMajor.name}`);
  return bits.length ? `${place.name} (${bits.join(", ")})` : place.name;
}

/** Stable public id: osm:n123, curated:traffic-chowk, learned:7. */
function publicId(place) {
  if (place.learnedId) return `learned:${place.learnedId}`;
  if (place.osmId) return `osm:${place.osmId}`;
  return `curated:${String(place.id).replace(/^c:/, "")}`;
}

function candidateOut(r, best) {
  const p = r.place;
  const out = {
    id: publicId(p),
    name: p.name,
    nameNe: p.ne || p.neAuto || null,
    label: labelOf(p),
    bookingName: p.bookingName,
    category: p.cat,
    lat: p.lat,
    lng: p.lng,
    ward: p.ward,
    area: p.area,
    score: Math.round(r.score * 100) / 100,
    matched: r.matched,
    source: p.source,
    osmId: p.osmId ? p.osmId.replace(/^n/, "node/").replace(/^w/, "way/").replace(/^r/, "relation/") : null
  };
  if (p.approx) out.approx = true;
  if (p.trips) out.trips = p.trips;
  if (best) out.distanceFromBestM = metres(best.place, p);
  return out;
}

const RELATION_EXTRA_M = { behind: 150, front: 100, opposite: 80, near: 250, inside: 0, corner: 60, gate: 40 };

function variantsOf(place) {
  const roman = place.roman || place.name;
  const mai = roman
    .replace(/\bchowk\b|\bchok\b/gi, "Chauk")
    .replace(/\bhospital\b|\baspatal\b/gi, "Haspatal")
    .replace(/\bschool\b/gi, "Iskul")
    .replace(/\btole\b|\btol\b/gi, "Tola")
    .replace(/\bbazar\b|\bbazaar\b/gi, "Bajar")
    .replace(/\bpokhari\b/gi, "Pokhar")
    .replace(/sh/g, "s").replace(/Sh/g, "S").replace(/v/g, "b").replace(/V/g, "B");
  return { ne: place.ne || place.neAuto || null, neGenerated: !place.ne && Boolean(place.neAuto), roman, maithili: mai !== roman ? mai : null };
}

/** Word groups that need their own retrieval: the whole mention, or reference place + target. */
function contentsOf(analysis) {
  return analysis.parts ? [analysis.parts.anchor, analysis.parts.target] : [analysis.content];
}

/** Rank candidates for one mention. rankFn(content, options) defaults to the in-memory index. */
function rankMention(ix, analysis, options, rankFn = (content, opts) => rankPlaces(ix, content, opts)) {
  const { content, ward, parts } = analysis;
  if (!parts) return { ranked: rankFn(content, { ...options, ward }), anchor: null };
  const anchorRank = rankFn(parts.anchor, { ...options, ward });
  const targetRank = rankFn(parts.target, { ...options, ward, anchor: anchorRank[0]?.score >= 0.5 ? anchorRank[0].place : null });
  if (targetRank[0] && targetRank[0].score >= 0.55) {
    return { ranked: targetRank, anchor: anchorRank[0] && anchorRank[0].score >= 0.5 ? anchorRank[0] : null };
  }
  return { ranked: anchorRank, anchor: null };
}

function resolveContent(ix, text, analysis, options) {
  const { ranked, anchor } = rankMention(ix, analysis, options);
  return finalizeMention(ix, text, analysis, ranked, anchor, options);
}

/** Turn ranked candidates into the public Resolution (rules decision). */
function finalizeMention(ix, text, analysis, ranked, anchor, options) {
  const { content, relation, ward } = analysis;

  if (!ranked.length && ward) {
    const w = ix.wards.find(x => x.ward === ward);
    if (w) {
      return finish(text, {
        status: "matched", confidence: 0.6, lat: w.lat, lng: w.lng, radiusM: RADIUS.ward,
        name: `Ward ${ward}`, nameNe: `वडा नं. ${ward}`, label: `Biratnagar Ward ${ward}`, bookingName: null,
        relation, ward, wardAsked: ward, candidates: [], reason: "Only a ward number was given.", chosenBy: "rules", ruleConfidence: 0.6
      });
    }
  }
  if (!ranked.length) {
    return finish(text, {
      status: "not_found", confidence: 0, lat: null, lng: null, radiusM: null, name: null, nameNe: null, label: null,
      bookingName: null, relation, ward: null, wardAsked: ward || null, candidates: [],
      reason: content.length ? "No known Biratnagar place matches these words." : "No place name was heard, only filler or direction words.",
      chosenBy: "rules", ruleConfidence: 0
    });
  }

  const best = ranked[0];
  const outside = content.filter(t => OUTSIDE.has(t.key));
  if (outside.length) {
    const nameKeys = new Set(aliasTokens(best.place.name).map(t => t.key || phoneticKey(t)));
    const named = outside.every(t => nameKeys.has(t.key));
    if (!named || best.score < 0.85 || content.every(t => OUTSIDE.has(t.key))) {
      return finish(text, {
        status: "not_found", confidence: 0, lat: null, lng: null, radiusM: null, name: null, nameNe: null, label: null,
        bookingName: null, relation, ward: null, wardAsked: ward || null,
        candidates: ranked.slice(0, options.limit || 5).map(r => candidateOut(r, r === best ? null : best)),
        reason: `"${outside.map(t => t.raw).join(" ")}" is outside Biratnagar.`
      });
    }
  }
  const rival = ranked.find(r => r !== best && metres(r.place, best.place) > 300);
  const gap = rival ? best.score - rival.score : 1;
  let confidence = best.score * (rival ? Math.min(1, 0.55 + 3 * gap) : 1);
  if (best.place.approx) confidence *= 0.92;
  if (anchor && metres(anchor.place, best.place) > 1500) confidence *= 0.85;
  confidence = Math.round(Math.max(0, Math.min(1, confidence)) * 100) / 100;
  const status = best.score < 0.45 ? "not_found" : rival && gap < 0.1 ? "ambiguous" : confidence < 0.5 ? "ambiguous" : "matched";

  const place = best.place;
  let radiusM = RADIUS[place.cat] || 60;
  if (place.approx) radiusM += 250;
  if (relation) radiusM += RELATION_EXTRA_M[relation.type] || 100;
  if (place.learnedId) radiusM = 50; // a learned point is where drivers actually stopped
  const reason = status === "matched"
    ? `Matched "${best.matched}"${relation ? `; caller said ${relation.type} (${relation.word}), exact side unknown` : ""}.`
    : status === "ambiguous"
      ? `Several places fit; best "${place.name}" vs "${rival ? rival.place.name : "?"}".`
      : "Only a weak match.";
  return finish(text, {
    status, confidence, ruleConfidence: confidence, chosenBy: "rules", lat: place.lat, lng: place.lng, radiusM,
    name: place.name, nameNe: place.ne || place.neAuto || null, label: labelOf(place), bookingName: place.bookingName,
    relation, anchor: anchor ? { name: anchor.place.name, lat: anchor.place.lat, lng: anchor.place.lng } : undefined,
    ward: place.ward || null, wardAsked: ward || null,
    variants: variantsOf(place),
    candidates: ranked.slice(0, options.limit || 5).map(r => candidateOut(r, r === best ? null : best)),
    reason
  });
}

function finish(text, result) {
  const out = { text, ...result };
  if (out.anchor === undefined) delete out.anchor;
  return out;
}

function singleAnalysis(ix, text) {
  const tokens = labelTokens(tokenize(ix, text)).filter(t => t.role !== "break").map(t => (t.role === "word" ? t : { ...t, role: "word" }));
  return analyse(tokens);
}

/** Resolve one piece of text (already known to be a single place). */
function resolvePlace(text, options = {}) {
  const ix = index();
  return resolveContent(ix, String(text ?? "").slice(0, MAX_INPUT), singleAnalysis(ix, text), options);
}

function normalizeOptions(options) {
  const limit = Math.max(1, Math.min(10, Number(options.limit) || 5));
  const near = options.near && Number.isFinite(Number(options.near.lat)) && Number.isFinite(Number(options.near.lng))
    ? { lat: Number(options.near.lat), lng: Number(options.near.lng) } : null;
  return { limit, near };
}

/**
 * Split a request into place mentions: [{ field: "place"|"pickup"|"destination", text, analysis }].
 * Rules only; retrieval and choosing happen per mention afterwards.
 */
function plan(ix, input = {}) {
  const out = { mentions: [] };
  if (input.pickup || input.destination) {
    out.mode = "trip";
    for (const field of ["pickup", "destination"]) {
      if (input[field]) {
        const text = String(input[field]).slice(0, MAX_INPUT);
        out.mentions.push({ field, text, analysis: singleAnalysis(ix, text) });
      }
    }
    return out;
  }
  const text = String(input.text ?? "").slice(0, MAX_INPUT);
  out.input = text;
  out.normalized = rawTokens(text).join(" ");
  const tokens = labelTokens(tokenize(ix, text));
  const segments = segment(tokens);
  const textOf = toks => toks.map(t => t.raw).join(" ");
  if (segments.some(s => s.label)) {
    out.mode = "trip";
    for (const field of ["pickup", "destination"]) {
      const toks = segments.filter(s => s.label === field).flatMap(s => s.tokens);
      if (!toks.length) continue;
      const analysis = analyse(toks);
      // Only filler ("send a car to Mal Pokhari"): the caller didn't name this end.
      if (!analysis.content.length && !analysis.ward && !analysis.relation) continue;
      out.mentions.push({ field, text: textOf(toks), analysis });
    }
  } else {
    out.mode = "single";
    const toks = segments.flatMap(s => s.tokens);
    const analysis = analyse(toks.length ? toks : tokens);
    out.mentions.push({ field: "place", text, analysis });
    if (analysis.pickupHint) out.fieldHint = "pickup";
  }
  return out;
}

/** Shared response wrapper for the sync (rules) and async (RAG) paths. */
function assemble(ix, planned, results, extra, started) {
  const out = { ok: true, mode: planned.mode };
  if (planned.input !== undefined) { out.input = planned.input; out.normalized = planned.normalized; }
  if (planned.mode === "trip") {
    out.pickup = results.pickup || null;
    out.destination = results.destination || null;
    if (out.pickup?.name && out.pickup.name === out.destination?.name) out.warning = "Pickup and destination resolved to the same place.";
  } else {
    out.place = results.place;
    if (planned.fieldHint) out.fieldHint = planned.fieldHint;
  }
  Object.assign(out, extra);
  out.attribution = ATTRIBUTION;
  out.data = { places: ix.meta.places, osmTimestamp: ix.meta.osmTimestamp };
  out.tookMs = Math.round(Number(process.hrtime.bigint() - started) / 1e4) / 100;
  return out;
}

/**
 * Understand a full request with the rules scorer and the in-memory index only (no database, no model).
 * input: { text } (one utterance, may hold both ends) or { pickup, destination } (already separated).
 * options: { limit, near: {lat, lng} }
 */
function understand(input = {}, options = {}) {
  const started = process.hrtime.bigint();
  const ix = index();
  const opts = normalizeOptions(options);
  const planned = plan(ix, input);
  const results = {};
  for (const mention of planned.mentions) {
    const near = mention.field === "destination" ? opts.near || (results.pickup?.lat ? results.pickup : null) : opts.near;
    results[mention.field] = resolveContent(ix, mention.text, mention.analysis, { ...opts, near });
  }
  return assemble(ix, planned, results, { method: "rules", retrieval: "memory", llm: { used: false, model: null, ms: null, error: "disabled" } }, started);
}

/** Rows for lib/places.js createPlaceIndex(): curated aliases plus every OSM place by its unique booking name. */
function placeIndexRows() {
  const ix = index();
  const rows = [];
  for (const place of ix.places) {
    const kind = place.cat === "airport" ? "airport" : place.cat === "road" ? "road" : place.cat === "tole" ? "area" : "landmark";
    // verified: the coordinate comes from OpenStreetMap, not from a hand estimate.
    const base = { place_name: place.bookingName, area: place.area || "Biratnagar", lat: place.lat, lng: place.lng, kind, verified: Boolean(place.osmId) };
    if (place.importance >= 1) {
      // Hand-made aliases behave like the place_aliases table (prefix and word matches allowed).
      rows.push({ ...base, alias: place.bookingName });
      for (const alias of place.extra) if (alias && !/[\u0900-\u097F]/.test(alias)) rows.push({ ...base, alias });
    } else {
      rows.push({ ...base, alias: place.bookingName, exactOnly: true });
    }
  }
  return rows;
}

/** Phonetic keys of a text with type words collapsed to their class ("temple" = "mandir" = "#mandir"). */
function searchKeys(text) {
  return rawTokens(text).map(raw => {
    const key = phoneticKey(raw);
    const cls = CLASSES.get(key);
    return cls ? "#" + cls : key;
  }).filter(key => !STOP.has(key) && !RELATIONS.has(key));
}

/** Rows for the place_records table (scripts/sync-place-records.js). */
function placeRecords() {
  const ix = index();
  return ix.places.map(place => {
    const variants = [...new Set([place.name, place.ne, place.neAuto, place.roman, ...place.alt, ...place.extra, variantsOf(place).maithili].filter(Boolean))];
    const keys = [...new Set(variants.flatMap(searchKeys))];
    return {
      id: publicId(place),
      name: place.name,
      name_ne: place.ne || place.neAuto || null,
      booking_name: place.bookingName,
      category: place.cat,
      ward: place.ward || null,
      area: place.area || null,
      lat: place.lat,
      lng: place.lng,
      near_landmark: place.nearMajor?.name || null,
      variants,
      search_text: keys.join(" "),
      keys,
      prior: Math.round(place.prior * 100) / 100,
      source: place.source,
      approx: Boolean(place.approx)
    };
  });
}

/** Pseudo-place for a learned pickup point so the rules scorer can rank it with the rest. */
function learnedPlace(ix, row) {
  const analysis = singleAnalysis(ix, row.phrase);
  const words = analysis.content.map(t => t.raw).join(" ") || row.phrase;
  const tokens = aliasTokens(words);
  const nearest = ix.places.reduce((best, p) => {
    const d = metres(row, p);
    return p.importance >= 1 && (!best || d < best.d) ? { p, d } : best;
  }, null);
  return {
    id: `learned:${row.id}`, learnedId: row.id, osmId: null, name: row.phrase, ne: null, neAuto: null, roman: null, alt: [],
    cat: "learned", lat: row.lat, lng: row.lng, ward: null, area: "Biratnagar", source: "learned", approx: false,
    importance: 0, extra: [], trips: row.trips || 1, prior: 0.6,
    aliases: tokens.length ? [{ text: words, tokens }] : [],
    classes: new Set(tokens.filter(t => t.cls).map(t => t.cls)),
    bookingName: nearest && nearest.d < 400 ? nearest.p.bookingName : null,
    nearMajor: nearest && nearest.d < 2500 ? { name: nearest.p.name, d: nearest.d } : null,
    relation: analysis.relation
  };
}

function stats() {
  return { ...index().meta, attribution: ATTRIBUTION };
}

module.exports = {
  understand, resolvePlace, placeIndexRows, placeRecords, stats, phoneticKey, keySimilarity, buildIndex, rawTokens, ATTRIBUTION,
  // Building blocks for the retrieval-augmented path (lib/place-rag.js).
  index, plan, contentsOf, rankMention, rankPlaces, finalizeMention, assemble, normalizeOptions, searchKeys, learnedPlace,
  publicId, candidateOut, labelOf, metres, RADIUS, RELATION_EXTRA_M,
  _setIndex: ix => { INDEX = ix; }
};
