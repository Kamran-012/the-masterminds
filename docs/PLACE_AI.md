# Biratnagar place AI: `/api/places/understand`

For Daksha's call system. It turns what a caller says or types into a coordinate,
a confidence score and ranked candidates. It does **not** run the call: reading a
place back to the caller, asking again and handing over to a person all stay in
the call system. This endpoint only reports what it understood and how sure it is.

- **Fast and offline.** Answers come from memory (~1–5 ms, plus about 0.3 s once
  per server instance to build the index). No database, no map API, no model call.
  It keeps working when Neon is down.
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

Headers:

- `Authorization: Bearer <VOICE_BOOKING_WEBHOOK_SECRET>` is optional. Send it
  from the call server: callers with the token are not rate limited. Calls
  without it are limited to 120 requests a minute per IP address on each server
  instance, then get `429` with `Retry-After: 60`.
- No cookie, Origin header or sign-in is needed. The endpoint is read-only and
  returns no personal data.

`GET /api/places/understand?text=...` (or `?pickup=...&destination=...`,
`&lat=&lng=`, `&limit=`) returns the same response. Use it for quick tests in a
browser.

## Response

`200` with JSON:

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
| `status` | `matched`: one place clearly fits. `ambiguous`: two or more different places (over 300 m apart) score about the same, or the match is weak. `not_found`: nothing usable. `lat`/`lng`/`name`/`bookingName` are `null`, except when only a ward was given (then the ward centre). |
| `confidence` | The best candidate's score, lowered when a different place scores close to it, when the coordinate is only an estimate, or when a reference place is far from the result. |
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
