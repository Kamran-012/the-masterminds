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

## Voice platform contract

Connect a Nepal-reachable inbound telephone number and a Nepali speech agent to this endpoint. The voice agent should collect the caller name, repeat back the caller's details, convert Nepali speech/place names to canonical names supported by GoRide's place index, verify that the caller controls the phone number (for example, through the provider's OTP/verification step), and only then submit the completed booking.

Send HTTPS JSON with an Authorization bearer token:

```http
POST /api/voice/bookings
Authorization: Bearer <VOICE_BOOKING_WEBHOOK_SECRET>
Content-Type: application/json
```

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

Required fields:
- `callId`: stable unique ID for the call; retries with the same ID are idempotent.
- `callerPhone`: Nepal mobile number in local or +977 format.
- `callerVerified`: must be true only after the voice platform has verified the caller's phone ownership.
- `pickup` and `destination`: names that resolve through GoRide's existing place index.
- `vehicle`: `Bike`, `Car`, or `Auto / E-rickshaw`.

The endpoint rejects unknown stops rather than inventing coordinates. The voice agent should ask the caller to repeat or choose a clearer nearby landmark when a stop cannot be resolved. The API response includes the ride ID and fare; the voice agent can read the summary back to the caller. SMS receipt is sent immediately when configured, and the driver-confirmation SMS is sent after acceptance.

## Telephony deployment

This repository does not provision a Nepal telephone number or operate a SIP trunk. Obtain an inbound number/SIP service from a Nepal telecom provider, then connect its SIP/voice platform to a Nepali-capable voice agent and configure the agent's secure webhook to call the endpoint above. Test real calls on NTC and Ncell before publishing the number. Do not expose the webhook secret in the browser or voice prompt.

A provider-neutral SIP connection is intentional: international CPaaS providers do not all offer inbound Nepal numbers. For example, Twilio's current Nepal voice page says it has no voice-enabled numbers in Nepal. A Nepal SIP line and a Nepali speech agent are therefore the safer deployment architecture.
