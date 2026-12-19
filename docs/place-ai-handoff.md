# Biratnagar place AI: handoff notes

Goal (from Kamram): a behind-the-scenes AI that knows every part of Biratnagar
from the app's map, and turns a spoken or typed description ("Rani Mandir
pachhadi", "ट्राफिक चोकबाट कोशी अस्पताल") into coordinates with a confidence
score and candidate matches. Daksha's call system owns the call flow, read-back
and hand-over to a person; this side only returns matches and confidence.

## Done on this branch

- `lib/biratnagar-landmarks.js`: about 37 hand-made Biratnagar places with
  Devanagari, romanized, Maithili/Hindi spellings and misspellings. Coordinates
  marked `approx: true` are my estimates and must be checked on the map.

## What exists in the repo already

- `lib/places.js`: alias index built from the `place_aliases` table (only 10
  rows in the live Neon DB). Its `normalize()` strips all Devanagari, so
  Devanagari text matches nothing today.
- `server.js` `placeIndex()` loads that table; `POST /api/voice/bookings`
  (Daksha) resolves pickup/destination text through `places.resolveTrip`, so it
  fails for any place not in that table.
- The app map is OpenFreeMap (OpenMapTiles schema, OpenStreetMap data, ODbL).

## Status (December 2026)

Items 1–4 below are built: see `docs/PLACE_AI.md`. Still open:

- Rebuild `geo/biratnagar-places.json` from Overpass. The current file comes
  from the Humanitarian OpenStreetMap Team's export because overpass-api.de
  reset every connection from the build session, so it has no wards and no
  junction-only chowks.
- Confirm on the map the 25 landmarks still marked `approx` (Traffic Chowk,
  Koshi Hospital, Rani Mandir…).
- Fix the seeded `Birat Medical College` row in `place_aliases` (about 9.6 km
  off). Bookings already use the mapped point.

## Original plan

1. `scripts/build-biratnagar-places.js`: query Overpass for every named feature
   in the bbox 26.38,87.20,26.56,87.36 (amenity, shop, place, tourism, leisure,
   religion, healthcare, office, named highways with `out center`, admin
   wards), keep name, name:ne, name:en, alt_name, old_name, short_name; merge
   same-name road segments; write `data/biratnagar-places.json` with the
   attribution "© OpenStreetMap contributors, ODbL". Export the transform so it
   can be tested on a fixture. This session could not reach overpass-api.de or
   tiles.openfreemap.org (blocked by its network settings).
2. Resolver (`lib/place-ai.js` planned): transliterate Devanagari to Latin,
   split attached postpositions (बाट, देखि, सम्म, तिर, मा, सँ, तक, धरि),
   phonetic keys (ch/chh, sh/s, aa/a, v/w/b, ph/f, doubled letters), token
   fuzzy match against a vocabulary of distinctive alias words, generic words
   (chowk, mandir, hospital, school, tole, road...) handled separately, ward
   numbers ("ward 5", "वडा नं ५"), relative words (pachhadi/agadi/najik/nera/
   gate/behind/near) returned as `relation`. Pickup vs destination from markers
   (from/bata/dekhi/se/san vs to/samma/tak/tira/jana/jaib/pugnu). Return per
   field: best match, top candidates with scores, confidence, ambiguity flag.
3. Endpoint `POST /api/places/understand` (read-only, no personal data); add it
   to the public-route and trusted-write exemptions in `server.js` next to
   `/api/voice/bookings`. Merge the knowledge base (roman aliases only) into
   `placeIndex()` so Daksha's booking endpoint accepts the returned names.
4. Tests in `test/` with 8+ real-sounding requests (mixed scripts, misspellings,
   unknown place). Baseline: `npm test` passes 119/119.
5. Vercel production has no `GEMINI_API_KEY` and no
   `VOICE_BOOKING_WEBHOOK_SECRET`, so Daksha's voice endpoint returns 401 there
   until that secret is added.
6. Open a PR; Kamram wants to be asked before anything merges to main.
