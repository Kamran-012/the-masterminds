# Book from a recorded call (free, no laptop on the call)

A rider with any phone and no internet calls the team's GoRide number and says where they are going. The phone
answers by itself and records the call. When the call ends, the phone uploads the recording with the caller's
number. GoRide turns it into text with Gemini, finds both places with the place AI, and:

- **sure of the pickup and the drop-off:** books the ride under the caller's number, the same way the call desk
  does. Drivers get the offer, the admin is alerted (`lib/booking-alerts.js`), and the rider gets the usual SMS receipt
  with the trip and fare, then the driver's details when a driver accepts;
- **not sure, or nothing heard:** books nothing, sends the rider an SMS saying the call wasn't clear and asking them
  to call again and say "from where to where" slowly, and tells the admin what was heard.

Nobody has to be at the phone or a laptop. It costs nothing beyond a normal local call for the rider and the
Gemini free tier. Bookings are for now: the app has no scheduled rides yet.

```
rider calls ─► team phone auto-answers + records ─► call ends ─► Automate uploads the file + caller number
    ─► POST /api/voice/recordings ─► Gemini speech to text ─► place AI ─► book, or SMS "not clear"
```

Compared with **Answer by itself** on the call desk (`docs/CALL_BOOKING.md`), the rider hears no questions and no
read-back, so one clear sentence matters. Use whichever suits the demo: the call desk talks back, this one needs
no laptop.

## What the caller hears

Nothing after the phone picks up: Android doesn't let an app play sound into a phone call. Put the instructions
wherever the number is shown, for example:

> Call 98XXXXXXXX. When it picks up, say where you are and where you're going, like
> "Rani Mandir pachhadi bata Traffic Chowk, bike", then hang up. You'll get an SMS.
> Calls are recorded only to book your ride and are deleted after.

## Set up the team phone

1. **Record calls automatically**, as mp3 or m4a (not AMR, which Gemini can't read):
   - Xiaomi, Redmi, POCO with the Mi dialer: Phone app > Settings > Call recording > Record calls automatically, for all numbers.
   - Samsung: Phone app > ⋮ > Settings > Record calls > Auto record calls, for all calls.
   - Then make one test call and note the folder where the recording appears (the Files app shows it, e.g.
     `MIUI/sound_recorder/call_rec` on older Xiaomi phones or `Recordings/Call` on Samsung).
2. **Install Automate** (LlamaLab, free on the Play Store) and build this flow. Block names below are as Automate
   shows them; if one is named a little differently on your phone, search the block list for the action.
   1. **Call incoming**: proceed when a call rings. Save the phone number output to a variable `caller`.
   2. **Delay**: 2 seconds.
   3. **Call answer**.
   4. The block that **waits for the call to end** (Call end / Call ended).
   5. **Delay**: 3 seconds, so the recorder finishes saving.
   6. **File list** on the recordings folder from step 1, newest first; take the first file as `file`.
   7. **HTTP request**:
      - URL `https://the-masterminds.vercel.app/api/voice/recordings`, method POST
      - Request headers: `Authorization` = `Bearer ` followed by your `VOICE_RECORDING_UPLOAD_SECRET`
      - Request content type: multipart/form-data, with fields `phone` = `caller`, `id` = the file's name, and the
        file itself as `audio`
      - Save the response status code as `status`
   8. **Expression true?** `status = 200`: yes → **File delete** `file`, then back to step 1.
      `status = 429` or `503` (Gemini busy or not set up): **Delay** 60 seconds and go back to step 7, up to 3 times.
      Anything else: leave the file and go back to step 1, and check the admin alerts.
3. Give Automate the permissions it asks for (phone, call log, files), turn off battery saving for it, and start the flow.
4. Test: call the number from another phone, say a trip, hang up. You should get the SMS receipt, and the admin
   number the alert.

Keep the secret only in Automate and on Vercel. If the phone is lost, change `VOICE_RECORDING_UPLOAD_SECRET` on Vercel.

## Server settings (Vercel)

| Setting | Needed | What it does |
|---|---|---|
| `VOICE_RECORDING_UPLOAD_SECRET` | yes | 32+ random characters. Only the team phone knows it. |
| `GEMINI_API_KEY` | yes | Already used by the call desk. Speech to text uses `GEMINI_STT_MODEL`. |
| `SMS_PROVIDER`, `KUSHA_SMS_API_TOKEN` | for any SMS | The existing SMS settings: receipt, "not clear" SMS and alerts. |
| `ADMIN_ALERT_PHONES`, `ADMIN_ALERT_WEBHOOK_URL`, `PHONE_BOOKING_DRIVER_SMS` | no | Admin and driver alerts, as in `docs/PHONE_LINE.md`. |

## The upload

`POST /api/voice/recordings` with `Authorization: Bearer <VOICE_RECORDING_UPLOAD_SECRET>` (or `?key=<secret>` in the URL, for phone apps that can't set headers), as multipart (`audio` file,
`phone`, `id`), as the raw audio with `?phone=…&id=…`, or as JSON `{ audio: base64, mimeType, phone, id }`.
mp3, m4a/mp4, aac, ogg, wav, flac and webm are accepted, up to 1 MB (about 4 minutes at 32 kbps).

| Answer | Meaning | The phone should |
|---|---|---|
| 200 `{ action: "booked", rideId }` | booked | delete the recording |
| 200 `{ action: "unclear" }` | rider asked by SMS to call again; admin told | delete the recording |
| 200 `{ action: "handoff" }` | couldn't book (e.g. rider already has a ride); rider told a person will call; admin told | delete the recording |
| 429 / 503 | Gemini busy or not set up | keep it and try again later |
| 400 / 401 / 413 / 415 | bad number, wrong secret, too big, AMR or unknown format | keep it and check the settings |

The same `id` twice books once and sends one "not clear" SMS, so retries are safe.

## Privacy

- GoRide never saves the audio. It is held in memory while Gemini transcribes it, and the phone deletes its copy
  after a 200.
- On Gemini's free tier, Google may use what is sent to improve its products. Tell callers their call is recorded
  to book the ride, and use a paid Gemini key before taking real riders' calls.
- The admin chat webhook shows the caller's number masked; the admin SMS shows it in full.
