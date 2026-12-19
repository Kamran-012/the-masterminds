# Biratnagar place AI: `/api/places/understand`

For Daksha's call system. It turns what a caller says or types into a coordinate,
a confidence score and ranked candidates. It does **not** run the call: reading a
place back to the caller, asking again and handing over to a person all stay in
the call system. This endpoint only reports what it understood and how sure it is.

- **Retrieval-augmented.** For each place mention it retrieves the top ~10
  candidate places, then an LLM (Gemini, the model the repo already uses) picks
  the pickup and destination **only from those candidates** and gives a
  confidence. See [How it decides](#how-it-decides).
  - Retrieval reads Postgres (`place_records`, with trigram and pgvector search,
    plus pickup points learned from finished trips) and falls back to an
    in-memory index when the database is unavailable.
  - When `GEMINI_API_KEY` is missing, the model fails, the model times out
    (6 s, `PLACE_LLM_TIMEOUT_MS`) or `"llm": false` is sent, the rules scorer chooses instead. The answer
    has the same shape either way, and `method` says which one decided.
- **Always answers.** Without the database and without the model, it still
  answers from memory in about 1–5 ms. If the database is not ready within
  1.5 s (cold start, Neon down), that request answers from memory
  (`"retrieval": "memory"`). With Postgres and no model, a warm request takes
  about 10–25 ms; the model adds its own time (`llm.ms`, at most 6 s; `gemini-3.5-flash-lite` by default, `GEMINI_PLACE_MODEL` to change it).
- **Knowledge.** Named OpenStreetMap features in and around Biratnagar from
  `geo/biratnagar-places.json`, plus hand-made local aliases in
  `lib/biratnagar-landmarks.js`. See [Current data](#current-data) for what is
  in there today and what is still missing.
- **Languages.** Nepali (Devanagari or romanized), Maithili, Hindi and English,
  including mixes. The request can be ASR output with spelling errors.

## Request

`POST /api/places/understand` with `Content-Type: application/json`.

| Field | Type | Notes |
|---|---|---|
| `text` | string, ≤300 chars | One utterance. It may hold one place ("Rani Mandir pachhadi") or both ends of a trip ("Traffic Chowk bata Koshi hospital"). |
| `pickup` | string | Use this and/or `destination` instead of `text` when your flow already asked for each end separately. Ignored when `text` is set. |
| `destination` | string | See `pickup`. |
| `near` | `{ "lat": number, "lng": number }` | Optional. The caller's GPS position or the last confirmed pickup. Places near it rank a little higher. |
| `limit` | number 1–10 | Optional. Number of candidates per place (default 5). |
| `llm` | boolean | Optional, default `true`. `false` skips the model and uses the rules scorer only (faster, deterministic). |

Headers:

- `Authorization: Bearer <VOICE_BOOKING_WEBHOOK_SECRET>` is optional. Send it
  from the call server: callers with the token are not rate limited. Calls
  without it are limited to 120 requests a minute per IP address on each server
  instance, then get `429` with `Retry-After: 60`. Of those, 20 a minute may use the
  model; the rest answer with the rules (`"llm": { "error": "disabled" }`).
- No cookie, Origin header or sign-in is needed. The endpoint is read-only and
  returns no personal data.

`GET /api/places/understand?text=...` (or `?pickup=...&destination=...`,
`&lat=&lng=`, `&limit=`) returns the same response. Use it for quick tests in a
browser.

## Response

`200` with JSON. **Contract stability:** fields are only ever added. The fields
below keep their names, types and meaning. Clients should ignore fields they do
not know.

```jsonc
{
  "ok": true,
  "mode": "single",              // "single": one place in `place`; "trip": `pickup` and/or `destination`
  "input": "Rani Mandir pachhadi",
  "normalized": "rani mandir pachhadi",   // romanized, lowercased text the matcher saw
  "place": {                      // a Resolution (see below); in trip mode: "pickup" and "destination"
    "text": "Rani Mandir pachhadi",
    "status": "matched",          // "matched" | "ambiguous" | "not_found"
    "confidence": 0.9,            // 0..1, see "Using the confidence"
    "lat": 26.418, "lng": 87.2675,
    "radiusM": 460,               // how far the real spot may be from lat/lng
    "name": "Rani Mandir",
    "nameNe": "रानी मन्दिर",       // Devanagari, for Nepali read-back (may be generated, see variants)
    "label": "Rani Mandir (near Rani)",    // name with context, good for "did you mean…"
    "bookingName": "Rani Mandir", // send this to POST /api/voice/bookings as pickup/destination
    "relation": { "type": "behind", "word": "pachhadi" },   // or null
    "ward": 3,                    // ward of the matched place, when OpenStreetMap has wards
    "wardAsked": null,            // ward number the caller said, if any
    "variants": { "ne": "रानी मन्दिर", "neGenerated": false, "roman": "Rani Mandir", "maithili": null },
    "candidates": [               // best first, up to `limit`
      { "name": "Rani Mandir", "nameNe": "रानी मन्दिर", "label": "Rani Mandir (near Rani)",
        "bookingName": "Rani Mandir", "category": "temple", "lat": 26.418, "lng": 87.2675,
        "ward": 3, "area": "Biratnagar", "score": 0.98, "matched": "rani mandir",
        "source": "osm+curated", "osmId": "node/123456" },
      { "name": "Rani", "...": "...", "score": 0.7, "distanceFromBestM": 560 }
    ],
    "reason": "Matched \"rani mandir\"; caller said behind (pachhadi), exact side unknown."
  },
  "fieldHint": "pickup",          // only in single mode, when the caller said "...ma chhu" / "pickup" etc.
  "method": "llm",               // who chose the final answer: "llm" or "rules"
  "retrieval": "postgres",       // where the candidates came from: "postgres" or "memory"
  "llm": { "used": true, "model": "gemini-3.5-flash-lite", "ms": 820, "error": null },
                                 // error: null | "no_key" | "disabled" | "timeout" | "unreachable"
                                 //        | "http_<status>" | "bad_answer" | "no_candidates"
  "attribution": "Map data © OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright)",
  "data": { "places": 9000, "osmTimestamp": "2026-12-19T..." },
  "tookMs": 1.4
}
```

Trip mode (`"text": "ट्राफिक चोकबाट कोशी अस्पताल"`, or `pickup`/`destination`
fields) returns `"mode": "trip"` with `"pickup"` and `"destination"` Resolutions.
Either one is `null` when the caller did not mention it, for example
"hawai adda jana" gives only a destination. `"warning"` is set when both ends
resolve to the same place.

### Resolution fields

| Field | Meaning |
|---|---|
| `confidence` (v2) | From whoever chose the answer (`chosenBy`), returned as is, low values included. It is never raised to hide doubt. |
| `chosenBy` | `"llm"` or `"rules"` for this place. |
| `ruleConfidence` | The rules scorer's confidence for its own best candidate, always present. Useful to compare with the model's. |
| `candidates[].id` | Stable id: `osm:n123` / `osm:w456` (OpenStreetMap), `curated:traffic-chowk` (hand-made), or `learned:<n>` (pickup point learned from finished trips). |
| `candidates[].trips` | Learned candidates only: how many finished trips the point is based on. |
| `status` | When the model chose: `matched` if its confidence is ≥ 0.5, `ambiguous` below that, `not_found` if it said no candidate fits (the candidates are still listed). When the rules chose: `matched`: one place clearly fits. `ambiguous`: two or more different places (over 300 m apart) score about the same, or the match is weak. `not_found`: nothing usable. `lat`/`lng`/`name`/`bookingName` are `null`, except when only a ward was given (then the ward centre). |
| `confidence` when `chosenBy` is `"rules"` | The best candidate's score, lowered when a different place scores close to it, when the coordinate is only an estimate, or when a reference place is far from the result. |
| `lat`, `lng`, `radiusM` | Best estimate. With a relation ("pachhadi", "najik"), the coordinate is the reference place itself and `radiusM` is wider, because the side is unknown. |
| `relation` | `{ type, word, side? }`, where `type` is one of `behind`, `front`, `opposite`, `near`, `inside`, `corner`, `gate`, and `side` is `left`/`right` when said. |
| `anchor` | Present when the caller named a place next to another place ("Traffic Chowk najik ko Kali Mandir"): the reference place used to pick the right Kali Mandir. |
| `candidates[].source` | `osm` (OpenStreetMap), `curated` (hand-made list, not on OpenStreetMap), or `osm+curated`. |
| `candidates[].approx` | `true` when the coordinate is a hand estimate not found on OpenStreetMap. Ask for a nearby landmark. |
| `bookingName` | Unique name that `POST /api/voice/bookings` accepts exactly. Duplicated names get context, e.g. `"Shiva Mandir near Traffic Chowk"`. |

### Errors

| Status | When |
|---|---|
| `400` | Invalid JSON, or none of `text`, `pickup`, `destination` sent. |
| `405` | Method other than GET/POST. |
| `429` | Anonymous rate limit hit (see headers above). |

## Using the confidence (suggested, the call system decides)

| Result | Suggested handling |
|---|---|
| `matched`, confidence ≥ 0.8 | Read back `label` or `nameNe` ("Rani Mandir pachhadi, hoina?") and continue. |
| `matched` 0.5–0.8, or `ambiguous` | Offer the top 2–3 `candidates[].label` and let the caller choose, or ask for a nearby landmark or ward. |
| `not_found`, or confidence < 0.5 after asking again | Hand over to a person. |
| `relation` present | The pin is the reference place; the driver may need to call. Pass `relation.word` along to the driver. |

## How it decides

1. **Mentions.** Rules split the utterance into pickup and destination mentions
   and pull out relation words and ward numbers (see "What it understands").
2. **Retrieve ~10 candidates per mention.** Matching runs on phonetic keys, so
   spelling, ASR and Nepali/Maithili variants of one name look alike.
   - Postgres `place_records`: trigram similarity (`pg_trgm`) on the keys,
     unioned with nearest neighbours (`pgvector`, cosine distance) on a 256-dim
     embedding. The embedding hashes character 2- and 3-grams of the keys: it
     needs no model or network, and it is lexical, not semantic. Type words and
     common translations ("aankha" = eye) are normalised before embedding.
   - `place_learned`: phrases riders used, with where the driver actually picked
     them up. Points close together are grouped and returned as one `learned:`
     candidate with a trip count.
   - The candidates are re-scored by the rules scorer.
   - When Postgres or its tables are not available, the same scorer runs over
     the in-memory index.
3. **Choose.** Gemini receives the utterance and the numbered candidate lists
   (name, Devanagari name, category, ward, nearby landmark, rules score). It must
   answer with candidate ids from those lists (or none) and a confidence for
   each. Any id that is not in the list is rejected and the rules choice is used.
   Only the caller's place words and public map data are sent, never the phone
   number or name.
4. **Learn.** When a trip is completed, the phrase the rider used for the pickup
   is saved with the point where the driver started the trip. The point comes
   from the driver's GPS when the trip starts, kept only if it is fresh (under
   2 min) and within 3 km of the booked pickup. No phone numbers are saved. Phone
   bookings can pass the caller's own words as `pickupPhrase` to
   `/api/voice/bookings`, so learning uses them rather than the resolved name.

### `POST /api/places/learn` (call system or admin tooling)

Saves one confirmed pickup point by hand, for example after an operator confirms
it with the caller. It requires `Authorization: Bearer <VOICE_BOOKING_WEBHOOK_SECRET>`.

```json
{ "phrase": "Rani Mandir pachhadi", "lat": 26.4183, "lng": 87.2679, "rideId": "R123" }
```

`rideId` is optional; each ride can teach one point (a second call for the same
ride is ignored). The point is retrievable on the next request.

Returns `200 { "ok": true, "id": 42, "saved": true }`, or
`200 { "ok": true, "id": null, "saved": false, "reason": "..." }` when nothing was
saved (the phrase has no place words, e.g. "My current location"; the ride
already taught a point; or the tables are not migrated yet).

| Status | When |
|---|---|
| `400` | Missing phrase, coordinates outside Biratnagar (lat 26.3–26.7, lng 87.1–87.5), or a `rideId` that does not exist. |
| `401` | No valid token. |
| `405` | Method other than POST. |
| `503` | Database unavailable. |

### Database setup

Migration `db/migrations/034_place_rag.sql` creates `place_records` and
`place_learned`, and `rides.pickup_phrase`, `rides.actual_pickup_lat` and
`rides.actual_pickup_lng`. It enables `pg_trgm`, and `vector` where the server
offers it (Neon does; without it the embedding column is skipped and trigram
search still works).

Migrations run automatically when the server starts, so **merging to `main`
applies this one to the live Goride Neon database.** Vercel preview deployments
have no `DATABASE_URL` and touch no database. Then load the places:

```
DATABASE_URL=... npm run places:sync    # upserts geo/biratnagar-places.json + curated aliases
```

Until `places:sync` has run, retrieval uses the in-memory index (`"retrieval": "memory"`).
Run it again whenever `geo/biratnagar-places.json` or the curated list changes.

Tests: `npm test` covers the model step with a mocked Gemini and needs no
database. To also test Postgres retrieval and learning, point
`PLACE_RAG_TEST_DATABASE_URL` at a throwaway database (local, or a Neon test
branch) with the migrations applied. Never point it at the live database.

## Booking with the result

Send the chosen `bookingName` values as `pickup` and `destination` to
`POST /api/voice/bookings`. That endpoint resolves names through `placeIndex()`,
which now includes every knowledge-base place. Names from this knowledge base
match only exactly, so free text the caller said is still rejected with 422 there.

When a name exists in more than one source, the coordinate comes from the first of:

1. places verified on OpenStreetMap;
2. the `place_aliases` table;
3. hand estimates.

This matters for the seeded `Birat Medical College` row. It sits at
26.4378, 87.2881, about 9.6 km from the mapped hospital in Tankisinuwari
(26.5234, 87.2789), so bookings now use the mapped point. The table itself is
unchanged.

## Current data

`geo/biratnagar-places.json` holds **1,124 named places**, with OpenStreetMap
data as of 2026-12-03:

| Category | Count |
|---|---|
| schools | 180 |
| roads | 163 |
| banks | 141 |
| places of worship | 135 |
| restaurants | 126 |
| tols and villages | 65 |
| hospitals and clinics | 41 |
| chowks | 14 |
| other | rest |

Thirty-seven hand-made landmarks are added on top. Twelve of them matched an
OpenStreetMap feature and now use its coordinate; the hand estimates were off by
150 m to 9.6 km. The other 25 keep their estimate and are flagged `approx`,
including Traffic Chowk, Koshi Hospital and Rani Mandir.

**Source.** This session could not reach overpass-api.de: the connection was
reset even after the host was allowed. So this build comes from the
[Humanitarian OpenStreetMap Team's Nepal export](https://data.humdata.org/organization/hot)
(`scripts/import-hot-osm-export.py`). It is the same OpenStreetMap data, but
split into theme layers that only carry some tags. As a result:

- Chowks mapped only as road junctions, and named features outside the themes,
  are missing.
- There are no ward boundaries, so `ward` is `null` and a ward-only request is
  `not_found`.

Re-run the Overpass build below when overpass-api.de is reachable. It fetches
every named node, way and relation plus the ward boundaries, and the resolver
picks the new file up with no code change.

## What it understands

- **Scripts.** Devanagari is romanized with Nepali schwa deletion
  (`विराटनगर` → `biratnagar`). Devanagari digits work (`वडा नं ५`).
- **Spelling and ASR variants.** Everything is compared as phonetic keys:
  ch/chh/x/ksh, sh/s, v/w/b, ph/f, z/j, aspirated letters, long vowels, doubled
  letters, `ow`/`au` → o, a final `a`. On top of that, fuzzy matching allows 1–3
  edits depending on word length. So `trafik chok`, `kosi aspatal` and
  `kanchanbadi` all match.
- **Generic words as types.** `chowk = chok = chauk = चोक`,
  `mandir = temple = than = mandil`, `aspatal = hospital = haspatal`,
  `school = iskul = vidyalaya`, `tole = tol = tola`, `bazar = bajar = hatiya`,
  `pul = bridge`, `pokhari = pokhar`, … A type word alone ("mandir pachhadi") is
  never treated as a match.
- **Relation words.**
  - behind: pachhadi, pachhari, pichhe, peeche, pachhu (Maithili), behind
  - front: agadi, aage, aagu, samne
  - opposite: samunne, pari, opposite
  - near: najik, nera, paas, lag/lagme (Maithili), chheu, bagal, side, near
  - inside: bhitra, andar
  - corner: mod, mor, kuna, corner, ghumti
  - gate: gate, dhoka
  - left/right: baya, dayan, debre, dahine, left, right
- **Clauses.** Commas, `।` and sentence ends separate clauses, so
  "मेरो घर कालि मन्दिर नजिक, बसपार्क जानु छ" gives the pickup near Kali Mandir and
  the destination Bus Park. A clause of filler only ("… janu chha") is dropped.
- **Trip markers.**
  - from: bata/बाट, dekhi/देखि, se, Maithili `s`, "from …"
  - to: samma/सम्म, tak, dhari, jana, jaib/jayeb (Maithili), pugnu, chhodnu, "to …"
  - Postpositions glued to a word are split off (`चोकबाट`, `mandirpachhadi`).
- **Wards.** "ward 5", "wada no 5", "वडा नं ५", "panch number ward", "Biratnagar-5".
  The ward is used to pick between same-named places, and is returned alone
  when no place name was given.
- **Filler** in all four languages is ignored ("hajur", "mero", "dai", "hamra",
  "please", "ma … ma chhu").

## Updating the map data

```
node scripts/build-biratnagar-places.js      # full build; needs network access to overpass-api.de
npm test
```

Fallback, from the Humanitarian OpenStreetMap Team's Nepal export (themes only, no wards):

```
pip install pyarrow fsspec aiohttp
python3 scripts/import-hot-osm-export.py /tmp/hot.json
node scripts/build-biratnagar-places.js --input /tmp/hot.json --source hot --osm-date 2026-12-03
```

The script queries Overpass for every named node, way and relation in the box
26.38–26.56 N, 87.20–87.36 E (the metropolitan city, the Rani/Jogbani border,
the airport and the Duhabi edge), and for the city and ward boundaries. It merges
road segments with the same name into one road with several points, removes
node/outline duplicates, assigns each place its ward and municipality, and writes
one place per line so a rebuild shows up as a readable diff. With
`--input raw.json [--boundaries b.json]` it works from saved Overpass output instead.

Hand-made aliases go in `lib/biratnagar-landmarks.js`. Entries whose name or
alias matches an OpenStreetMap feature nearby take that feature's coordinate.
Entries marked `approx: true` that match nothing keep their estimate and are
flagged `approx` in responses.

## Credit and licence

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright),
available under the Open Database License (ODbL) 1.0. Every response carries the
`attribution` string. Show it wherever results appear on screen. The app's map
(OpenFreeMap tiles) uses the same OpenStreetMap data.
