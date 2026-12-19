# Place AI demo page and test set

**Demo page:** `/place-ai.html` (for example https://the-masterminds.vercel.app/place-ai.html once deployed).

- Type or say a ride request in Nepali (Devanagari or romanized), Maithili, Hindi or English.
  Voice uses the browser's speech recognition (Chrome and Edge; pick नेपाली, हिन्दी/मैथिली or English).
- It calls `POST /api/places/understand` ([docs/PLACE_AI.md](PLACE_AI.md)) and shows pickup (A) and drop (B)
  on the map, the matched names in English and Nepali, any "behind/near/opposite" phrase, the confidence,
  the other places it considered, and a verdict: **Ready to book**, **Would ask the rider to confirm**,
  or **Would hand over to a person** (any end with confidence below 50% or not found).
- When both ends are confident, a **Booking preview** shows the bike, auto and car fares from `public/ride-pricing.js`
  (the same pricing the server uses) and the SMS text that `POST /api/voice/bookings` sends. Nothing is booked.
- The **Test set** tab runs every case below against the live endpoint and shows accuracy by language.
  Click a case to see it on the map.
- **AI pick** (on by default) lets the resolver's language model choose among retrieved candidates. Turn it off to send `"llm": false` and see the rules scorer alone. The result shows which one picked each place.
- `?q=...` opens the page with a request already run. `?api=https://host` sends requests to another deployment.

The page only reads fields documented in PLACE_AI.md and ignores extra ones, so the resolver can add fields
(for example from a retrieval + LLM step) without breaking it.

**Test set:** `public/place-ai-cases.json`, 75 requests: English, romanized Nepali, Devanagari, Maithili, Hindi,
misspellings, relation words (pachhadi, agadi, najik, samunne, lagme), OpenStreetMap-only places, and requests that
should go to a person (outside the city, too vague). Expected answers were written by hand, not copied from the resolver.

```
node scripts/place-ai-eval.js                 # offline, rules only, against lib/place-ai.js
node scripts/place-ai-eval.js --verbose       # every case, not only misses
node scripts/place-ai-eval.js --url https://the-masterminds.vercel.app
node scripts/place-ai-eval.js --url https://the-masterminds.vercel.app --rules-only   # llm:false, deterministic
node scripts/place-ai-eval.js --json          # summary as JSON
node scripts/place-ai-eval.js --min 0.85      # exit 1 below 85%
```

Scoring lives in `public/place-ai-score.js`, shared by the page and the script so they report the same numbers.
`test/place-ai-booking-handoff.test.js` checks, offline, that every confident trip's `bookingName` values resolve
through the booking endpoint's place index to the same coordinates and get a fare.

A request counts as correct when every end names an expected place with confidence of at least 50%
(and the expected relation word, where the case has one), or correctly hands over.
