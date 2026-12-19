# Call GoRide from any phone: the AI picks up

A rider with a basic phone and no internet calls a GoRide number. The AI answers, asks where they are going,
reads the trip and fare back, books on "हो" (after a keypad code from SMS), and then GoRide tells the admin and
the drivers. Nobody at GoRide has to pick up.

```
rider dials ─► phone company answers ─► POST /api/voice/phone/twilio (or /telnyx) ─► lib/phone-line.js
                 (speech to text)          every step of the call                     │
                                                                                      ▼
                                       lib/call-agent.js + place AI (same conversation as the call desk page)
                                                                                      │ caller says हो
                                                                                      ▼
                                       SMS code ─► caller types it ─► createPhoneBooking ─► offer to drivers
                                                                                      │
                                                                                      ▼
                                       lib/booking-alerts.js: SMS / Slack or Discord to the admin, SMS to drivers
```

## Which way to take calls

| Way | Who answers | Rider pays | Cost to GoRide | Ready |
|---|---|---|---|---|
| **Team Android phone on speaker + call desk page** (`docs/CALL_BOOKING.md`) | The AI, through the laptop beside the phone. With **Answer by itself** the phone auto-answers and nobody has to be there | a normal local call | free | yes, tonight |
| **Twilio number + this webhook** | The AI, by itself | an international call to a US number (Twilio has no Nepal numbers) | Twilio trial credit, then per minute | needs a Twilio account |
| **Nepal number from Telnyx + this webhook** | The AI, by itself | a normal local call | Telnyx number and per-minute fees; Nepal numbers may need business papers | needs a Telnyx account and a Nepal number |
| **Ncell / NTC / AirFone SIP line into Asterisk** (`telephony/asterisk`) | keypad menu, or speech via `/api/voice/call-turn` | a normal local call | carrier contract | needs a carrier |

Free trials don't help here: Twilio's and Telnyx's trial accounts take calls only from numbers verified in the
account, and the trial number isn't Nepali. For the hackathon demo use the first row: it works now on the team's own Ncell or NTC number. For a real
service the AI-answers-by-itself rows run on this code with no changes; pick the provider by its webhook URL.

## What the caller hears

```
GoRide: नमस्कार, GoRide मा स्वागत छ। कहाँबाट कहाँ जाने हो, भन्नुहोस्।
Caller: रानी मन्दिर पछाडिबाट ट्राफिक चोक
GoRide: Rani Mandir पछाडि बाट Traffic Chowk, बाइक, भाडा 100 रुपैयाँ, नगद। बुक गरूँ? हो वा होइन भन्नुहोस्।
Caller: हो
GoRide: तपाईंको नम्बरमा छ अङ्कको कोड SMS गरिएको छ। कृपया फोनको keypad बाट त्यो कोड थिच्नुहोस्।
Caller: (types the code)
GoRide: बुक भयो। राइड नम्बर R-…, भाडा 100 रुपैयाँ। ड्राइभर खोज्दैछौं, ड्राइभरले स्वीकार गरेपछि SMS आउँछ। धन्यवाद।
```

Try it with no account: `node scripts/phone-line-simulate.js "रानी मन्दिर पछाडिबाट ट्राफिक चोक" "हो"`. It signs each
step the way Twilio does, follows the replies like the phone company would, and prints the SMS it would send.

The conversation rules are the call agent's (`docs/CALL_BOOKING.md`): bike and cash unless the caller says
otherwise, choices when a place is unclear, and a person after two misses or when the caller asks for one
(`VOICE_HANDOFF_NUMBER` is dialled; without it the call ends politely).

## Who is told

After every phone or SMS booking (this route, the call desk page, `/api/voice/call-turn`, `/api/voice/bookings` and
SMS booking), `createPhoneBooking` saves the ride, offers it to the nearest drivers as before, and then:

- **Admin:** an SMS to each number in `ADMIN_ALERT_PHONES`, and a message to `ADMIN_ALERT_WEBHOOK_URL` if set
  (a Slack or Discord incoming webhook; other hosts are refused). The chat message masks the rider's number.
- **Drivers:** the offer shows in the driver app as always. With `PHONE_BOOKING_DRIVER_SMS=on`, each driver who got
  the offer also gets an SMS with pickup, drop-off, vehicle and fare, never the rider's number (a driver sees that
  only after accepting). Leave this off once SMS-mode drivers (the driver app's SMS mode setting) get their offers
  by SMS from dispatch itself, so nobody gets the same ride twice.
- **Rider:** the SMS receipt now, and the driver's name and number by SMS when a driver accepts (unchanged).

A failed alert is logged and never undoes or delays the booking.

## Safety

- Every webhook must carry the phone company's signature: Twilio's `X-Twilio-Signature` (HMAC-SHA1 with
  `TWILIO_AUTH_TOKEN`) or Telnyx's `telnyx-signature-ed25519` (checked with `TELNYX_PUBLIC_KEY`, at most 5 minutes old).
  Unsigned or altered requests get 403.
- The call's state travels encrypted (AES-GCM with `VOICE_BOOKING_WEBHOOK_SECRET`) in the next step's URL, tied to
  the call ID and the caller's number, and expires after 15 minutes. The SMS code is never in it, only a keyed hash.
- Caller ID can be faked, so the ride is booked only after the caller types the 6-digit SMS code (5 minutes,
  3 tries, at most 3 codes per number in 10 minutes). `VOICE_TRUST_CALLER_ID=demo` skips the code for a demo
  without an SMS provider; don't use it on a public number.
- Only Nepali mobile numbers can book; other callers hear a short message and the call ends.

## Set up (Twilio)

1. Sign up at twilio.com and buy a voice number (a trial account has free credit and plays a short trial notice).
2. In the number's settings, set **A call comes in** to *Webhook*, `https://the-masterminds.vercel.app/api/voice/phone/twilio`, `HTTP POST`.
3. On Vercel, add the settings below and redeploy.
4. Call the number. Watch Vercel's logs for `[phone-line]` lines.

## Set up (Telnyx, for a Nepal number)

1. Sign up at telnyx.com, search for a Nepal (+977) number and complete any documents Telnyx asks for.
2. Create a TeXML application with the voice URL `https://the-masterminds.vercel.app/api/voice/phone/telnyx` (POST) and
   assign the number to it.
3. Copy the account's public key (Keys & Credentials) into `TELNYX_PUBLIC_KEY`.
4. Choose a speech engine that understands Nepali in the TeXML settings, then make a test call before sharing the number.

## Settings

| Setting | Needed | What it does |
|---|---|---|
| `VOICE_PUBLIC_ORIGIN` | yes | This site's https address, e.g. `https://the-masterminds.vercel.app`. Signatures are checked against it. |
| `VOICE_BOOKING_WEBHOOK_SECRET` | yes | 32+ random characters. Encrypts the call state and keys the SMS codes. |
| `TWILIO_AUTH_TOKEN` | for Twilio | From the Twilio console. |
| `TELNYX_PUBLIC_KEY` | for Telnyx | Base64 public key from the Telnyx portal. |
| `SMS_PROVIDER`, `KUSHA_SMS_API_TOKEN` | for the SMS code and alerts | The existing SMS settings. |
| `VOICE_TRUST_CALLER_ID=demo` | no | Book on yes without the SMS code. Demo only. |
| `VOICE_HANDOFF_NUMBER` | no | A person to dial when the AI hands over, e.g. `+97798XXXXXXXX`. |
| `VOICE_STT_LANGUAGE` | no | Speech recognition language, default `ne-NP`. |
| `VOICE_TTS_LANGUAGE`, `VOICE_TTS_VOICE` | no | Voice for GoRide's words, default `hi-IN` and `Polly.Aditi`: no phone voice speaks Nepali yet, and a Hindi voice reads Devanagari Nepali clearly. Set `VOICE_TTS_VOICE=` (empty) for the provider's default. |
| `VOICE_SPEECH_MODEL` | no | A Twilio speech model, e.g. `googlev2_telephony`. Test Nepali on a real call before relying on it. |
| `VOICE_CALL_LANG` | no | `ne` (default) or `en` for the first greeting. |
| `ADMIN_ALERT_PHONES` | no | Comma-separated admin mobile numbers for the booking SMS. |
| `ADMIN_ALERT_WEBHOOK_URL` | no | Slack or Discord incoming webhook for the booking message. |
| `PHONE_BOOKING_DRIVER_SMS=on` | no | Also SMS the offered drivers. |

## Limits to check on a real call

- Nepali speech recognition on an 8 kHz phone line is weaker than in the browser. Test landmarks callers really say.
- The Hindi voice reading Nepali sounds understandable but not native.
- A US Twilio number costs the rider an international call, so it's for testing, not for riders.
