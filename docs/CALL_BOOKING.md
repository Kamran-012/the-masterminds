# Booking a ride by phone call

A rider with any phone and no internet calls GoRide and says where they're going in Nepali, Maithili or English.
GoRide turns the speech into text, finds both places with the place AI, reads the trip and fare back, and books
only when the rider says yes (हो, हजुर, हँ, yes). When it isn't sure twice, or the rider asks for a person, the
call goes to a person.

```
caller speaks ─► speech to text ─► lib/call-agent.js ─► place AI ─► read-back ─► "हो" ─► createPhoneBooking ─► dispatch + SMS
                 (Gemini, or the                      (lib/place-rag.js)                    (same path as /api/voice/bookings)
                  browser as fallback)
```

| Caller says | GoRide says |
|---|---|
| रानी मन्दिर पछाडिबाट ट्राफिक चोक | Rani Mandir पछाडि बाट Traffic Chowk, बाइक, भाडा 100 रुपैयाँ, नगद। बुक गरूँ? हो वा होइन भन्नुहोस्। |
| हो | बुक भयो। राइड नम्बर R-…, भाडा 100 रुपैयाँ। ड्राइभर खोज्दैछौं, ड्राइभरले स्वीकार गरेपछि SMS आउँछ। धन्यवाद। |
| हमरा बरगाछी स नोबेल जाइब (Maithili) | Bargachhi Chowk बाट Nobel Medical College, बाइक, … बुक गरूँ? |
| I need to go to Koshi Hospital | Going to Koshi Hospital. Where should we pick you up? |
| Shiv Mandir bata airport | पिकअप कुन हो? पहिलो, Shiva Temple; दोस्रो, Koshi Hospital नजिकको Shiv Mandir; … |
| make it auto (at the read-back) | the same read-back with the auto fare |
| होइन | ठीक छ। फेरि भन्नुहोस्, कहाँबाट कहाँ जाने? |
| I want to talk to a person / मान्छे | hands over to a person |

Rules (`lib/call-agent.js`): an end is accepted when the place AI matched it at 80% or more. Between 50% and
80% the caller hears up to three choices and can answer with the name or पहिलो/दोस्रो/first/second. Two misses
in a row (place not understood, no answer, unclear yes or no) hand over. Bike and cash are the defaults; the
caller can say bike, auto or car at any point. Maithili speech is understood; replies are in Nepali.
Nothing is booked before a clear yes, and the server prices and checks the places again when it books.

## Ways to take a real call

### 1. Tonight: the team's Android phone on speaker + the call desk page (free, works now)

Ordinary phone calls on a Nepali SIM can't be read by an app, so the phone's speaker does the bridging.

1. A rider calls the team's GoRide number (any Ncell or NTC phone).
2. The team member answers, turns on the speaker and puts the phone next to a laptop with
   **https://the-masterminds.vercel.app/call.html** open in Chrome, in **Live call desk** mode, signed in as an admin.
3. They type the caller's number from the phone screen and press **Answer call**. GoRide greets the caller out loud.
4. From then on it's hands-free: GoRide listens until the caller stops talking, answers out loud, and books on yes.
5. If GoRide hands over, the yellow banner says why, and the team member simply carries on the call.

Tips: use a quiet room, laptop volume high, phone speaker about 30 cm from the laptop. Chrome asks once for the
microphone. **Practice** mode works with no sign-in and books nothing, so judges can try it on their own laptop.

**Answer by itself (nobody at the phone, still free).** Tick **Answer by itself** in Live call desk mode and press
**Start answering calls**. The page then waits. Set the phone to answer calls by itself on speaker:

- Xiaomi, Redmi, POCO: Phone app > ⋮ > Settings > Calling accounts > Auto-answer, choose **Always** and a 3 second delay.
- Other Android phones: search Settings for "auto answer". Samsung's version works only with a headset or Bluetooth
  device connected. Otherwise the free **Automate** app can do it: a flow of *Call incoming*, *Delay 1 s*, *Call answer*.
- Make sure the call comes out of the speaker. If the phone answers into the earpiece, turn on speaker in the same app
  or flow, and test it once.

When the caller's "hello" comes through the speaker, GoRide greets them, asks for their 10-digit mobile number,
reads it back digit by digit, and carries on as above. After the call it waits for the next one. **End call** stops it.
If GoRide can't get the number twice, it says so and the yellow banner shows. Background talk can start a call by
mistake, so keep the phone and laptop in a quiet corner.

**Recorded calls (no laptop on the call, still free).** The phone answers and records the call by itself, and
uploads the recording when the call ends; Gemini reads the trip, GoRide books it or SMSes the rider that the call
wasn't clear. See `docs/CALL_RECORDING.md`.

Trial accounts don't replace this for free: Twilio's and Telnyx's free trials only take calls from numbers you have
verified yourself, and their numbers aren't Nepali, so judges couldn't call them from their own phones.

### 2. Later: a real number where the AI picks up by itself (Twilio or Telnyx)

See `docs/PHONE_LINE.md`: the phone company does speech recognition and posts each step to
`/api/voice/phone/twilio` or `/api/voice/phone/telnyx`; GoRide answers with TwiML. No browser or person is needed.

### 3. Later: a phone line that sends audio to a server (VoIPBin or Asterisk, already in the repo)

When the team has a SIP line or a hosted PBX for the GoRide number (see `docs/VOIPBIN_INTEGRATION.md` and
`telephony/asterisk/README.md`), the provider does the speech recognition and calls:

```http
POST /api/voice/call-turn
Authorization: Bearer <VOICE_BOOKING_WEBHOOK_SECRET>

{ "callId": "provider-call-id", "callerPhone": "98XXXXXXXX", "lang": "ne", "transcript": "", "sessionToken": null, "callerVerified": false }
```

The answer has `say` (read it to the caller), `action` (`listen`, `confirm`, `verify`, `booked`, `handoff`, `end`)
and a sealed `sessionToken` to send with the next turn. `verify` means the caller said yes but the provider hasn't
checked the caller's number: run the OTP step, then send the same turn again with `callerVerified: true`.
On `handoff`, transfer the call to a person. This route needs no browser and no user session.

## Gemini Live: Gemini talks with the caller (optional)

On the call page, **Voice: Gemini Live** lets Gemini hold the whole conversation by voice instead of GoRide's fixed
questions. Google lists Nepali (`ne`) and Maithili (`mai`) as supported by its 3.x Live models (not by the older
2.5 Live models), and the model answers in the language the caller speaks.

- The browser gets a one-use token from `POST /api/calls/live/token` (30 minutes, one session, same site only,
  3 a minute per address), so `GEMINI_API_KEY` never reaches the page. Audio goes straight between Chrome and Gemini
  (16 kHz in, 24 kHz out).
- Gemini can only act through three GoRide tools:
  - `quote_trip` → `POST /api/calls/live/quote`: the place AI checks both ends and prices the trip. It returns a fare
    only when both ends are sure, and otherwise returns options to read out. It books nothing.
  - `book_ride` → `POST /api/admin/calls/live-book` (admin): refused unless the caller's own last words,
    transcribed by Gemini, are a clear yes (हो, हजुर, हँ, yes…) and both places are still sure. The server prices the trip again.
    In Practice mode nothing is booked.
  - `hand_over`: shows the yellow banner, and the call ends for the AI after its goodbye.
- Model: `GEMINI_LIVE_MODEL`, default `gemini-3.8-live`. If AI Studio lists the model under another ID, set it here.
- When the token can't be made (no key, free tier busy, wrong model) the page switches to **Step by step** by itself.

Free tier: Google's pricing page lists free input and output for its Live models on the free tier. The exact
per-minute and per-day limits show in AI Studio under rate limits for your key, and preview models get tighter limits.
That is plenty for a demo, not for a public number.

With a real phone line later (Asterisk or VoIPBin), the same three tools apply. A small bridge would carry the call
audio (8 kHz) to and from a Gemini Live session (16 kHz in, 24 kHz out) and call the same routes; the provider's
caller-ID or OTP check takes the place of the admin sign-in. That bridge isn't built yet.

## Speech to text

`POST /api/calls/transcribe` with `{ audio: <base64>, mimeType: "audio/webm", lang: "ne" | "mai" | "en" }` returns
`{ transcript }` from Gemini (`GEMINI_API_KEY`; model `GEMINI_STT_MODEL`, default `gemini-3.6-flash`).
It's the better choice for Maithili, which browsers don't recognise. Without the key it answers 503, and when the
free tier is busy it answers 429; both carry `fallback: "browser"`, and the call desk then uses Chrome's own speech
recognition (Nepali `ne-NP`, English `en-IN`, Maithili through `hi-IN`). Recordings are capped at 1 MB and share the
place AI's rate limit for anonymous callers (20 a minute).

## Routes

| Route | Who calls it | Books? |
|---|---|---|
| `POST /api/calls/preview` | the call page in Practice mode, anyone | never |
| `POST /api/calls/transcribe` | the call page | no |
| `POST /api/admin/calls/turn` | the call page in Live mode, signed-in admin | yes, after "yes" |
| `POST /api/voice/call-turn` | a telephony provider, bearer secret | yes, after "yes" and caller verification |
| `POST /api/calls/live/token` | call page, Gemini Live | no |
| `POST /api/calls/live/quote` | Gemini Live's `quote_trip` tool | never |
| `POST /api/admin/calls/live-book` | Gemini Live's `book_ride` tool, signed-in admin | only after the caller's own yes |

This change also lets the existing provider routes (`/api/voice/turn`, `/api/voice/voipbin/otp/start`,
`/api/voice/voipbin/otp/booking`) through the cross-site check: providers send no Origin header, so they were
rejected with 403 before. Each still checks its own secret.

## Settings

- `GEMINI_API_KEY`: Gemini Live, speech to text and the place AI's model step. Optional; everything falls back without it.
- `GEMINI_LIVE_MODEL` (optional): the Live model ID, default `gemini-3.8-live`.
- `VOICE_BOOKING_WEBHOOK_SECRET` (32+ characters): only for `/api/voice/call-turn` from a provider.
- The SMS after booking and when a driver accepts uses the existing SMS settings.
