# GoRide phone booking integration

## What this adds

- A trusted server-to-server intake endpoint: `POST /api/voice/bookings`.
- Phone-origin rides are stored with `booking_source = 'phone'`; existing app rides remain `app`.
- A phone-booked ride uses the existing fare quote, PostgreSQL ride table, and driver dispatch flow.
- Only the assigned driver sees the phone-booking passenger's phone number. Drivers never see it while the ride is only an offer, and app-booked passengers' numbers remain hidden.
- When the booking is created, GoRide sends an SMS receipt. When a driver accepts, GoRide sends a second SMS confirmation with the driver name and contact number.

## Environment

Set these on the server (never in browser JavaScript):

- `VOICE_BOOKING_WEBHOOK_SECRET`: a long random secret shared only with the trusted voice platform.
- `SMS_PROVIDER=kusha`
- `KUSHA_SMS_API_TOKEN`: Kusha SMS API token.
- `SMS_TIMEOUT_MS=10000` (optional).

SMS delivery is disabled unless an SMS provider is configured. A failed SMS does not undo an accepted ride; the server logs a safe provider error code.

## Nepali voice conversation contract

The server now includes a Nepali-only conversation endpoint: `POST /api/voice/turn`. The telephony provider handles the phone audio and speech recognition, then sends each Nepali transcript to this endpoint. Use Google Cloud Speech-to-Text with locale `ne-NP` for recognition; Google lists Nepali support in its language table. A Nepali-capable TTS service reads the returned `say` text to the caller.

Send every turn over HTTPS with the same private bearer secret:

```http
POST /api/voice/turn
Authorization: Bearer <VOICE_BOOKING_WEBHOOK_SECRET>
Content-Type: application/json
```

First turn:

```json
{
  "callId": "provider-unique-call-id",
  "callerPhone": "98XXXXXXXX",
  "callerVerified": false,
  "utterance": ""
}
```

The response contains a Nepali `say` prompt and an encrypted `sessionToken`. For each later turn, send the same call ID and caller phone, the latest Nepali transcript, the latest session token, and `callerVerified: true` only after the phone provider has actually verified control of the caller's number:

```json
{
  "callId": "provider-unique-call-id",
  "callerPhone": "98XXXXXXXX",
  "callerVerified": true,
  "utterance": "मेरो नाम ... हो, ... बाट ... जानु छ।",
  "sessionToken": "<sessionToken from previous response>"
}
```

The assistant collects the passenger name, pickup, destination, vehicle and payment method; reads the complete summary back in Nepali; and waits for a clear confirmation. It returns `bookingReady: true` and a `bookingPayload` only after confirmation and caller verification. The telephony adapter must then POST that payload to `/api/voice/bookings` with the same bearer secret. Read the booking result back to the caller in Nepali. Never create a ride based only on a partial transcript or an unconfirmed summary.

The encrypted session token carries the conversation state between turns and expires after 15 minutes. Do not log it or expose the webhook secret to the browser or caller. The model only extracts fields; GoRide's existing booking endpoint remains responsible for validating place names, calculating the fare, creating the ride and dispatching drivers.

## Phone booking creation endpoint

After the caller confirms, send the payload to `POST /api/voice/bookings`:

```json
{
  "callId": "provider-unique-call-id",
  "callerPhone": "98XXXXXXXX",
  "callerName": "Passenger name",
  "callerVerified": true,
  "pickup": "Biratnagar",
  "destination": "Traffic Chowk",
  "vehicle": "Bike",
  "payment": "Cash"
}
```

The booking endpoint rejects unknown stops rather than inventing coordinates. If a stop cannot be resolved, the voice assistant should ask for a clearer nearby landmark. The response includes the ride ID and fare; SMS receipt is sent immediately when configured, and driver-confirmation SMS is sent after acceptance.

## Telephony deployment

This repository does not provision a Nepal telephone number or operate a SIP trunk. Obtain an inbound number/SIP service from a Nepal telecom provider, then connect its SIP/voice platform to a Nepali-capable voice agent and configure the agent's secure webhook to call the endpoint above. Test real calls on NTC and Ncell before publishing the number. Do not expose the webhook secret in the browser or voice prompt.

A provider-neutral SIP connection is intentional: international CPaaS providers do not all offer inbound Nepal numbers. For example, Twilio's current Nepal voice page says it has no voice-enabled numbers in Nepal. A Nepal SIP line and a Nepali speech agent are therefore the safer deployment architecture.
