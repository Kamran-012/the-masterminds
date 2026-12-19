# VoIPBin inbound phone booking prototype

This integration connects a VoIPBin inbound call flow to GoRide's existing phone-booking endpoint.

## What the prototype does

1. VoIPBin answers an incoming call.
2. A configured VoIPBin AI assistant speaks Nepali and collects the passenger name, pickup, destination, vehicle and payment method.
3. The AI reads the full summary back and must receive an explicit spoken confirmation.
4. The AI saves the booking fields to the flow using the `set_variables` tool, then ends its AI session with `stop_service`.
5. The flow sends an OTP to the incoming caller ID using GoRide's configured SMS provider.
6. The caller enters the six-digit OTP using the phone keypad (DTMF).
7. GoRide verifies the OTP and only then calls the existing `/api/voice/bookings` handler. Existing fare validation, duplicate protection, driver dispatch and SMS receipts remain in use.

Caller ID by itself is not proof of phone ownership. The OTP step is required before GoRide marks the caller as verified.

## Required GoRide environment

Set these server-side values:

- `VOICE_BOOKING_WEBHOOK_SECRET`: existing private secret used by the GoRide phone-booking handler (at least 32 characters).
- `VOIPBIN_WEBHOOK_SECRET`: a different random secret, at least 32 characters, used by the VoIPBin flow callbacks.
- `SMS_PROVIDER=kusha` and `KUSHA_SMS_API_TOKEN` for real OTP delivery.

For local automated tests only, `SMS_PROVIDER=mock` can be used when `NODE_ENV=test` or `development`. Mock SMS does not deliver a message to a real phone. With `SMS_PROVIDER=disabled`, OTP creation fails safely and no phone booking is created.

Run database migrations before testing:

```sh
npm run db:migrate
npm test
```

Migration `032_voice_phone_verification.sql` creates short-lived OTP challenge storage. Only an HMAC digest is stored; the plaintext OTP is not saved. Codes expire after five minutes and have a maximum of five incorrect attempts. The endpoint limits OTP sends to three per phone number in ten minutes and opportunistically deletes verification records older than one day.

## Configure the VoIPBin AI assistant

Create an AI resource in VoIPBin. Generate the prompt from the repository:

```js
const { createGoRideAiInstructions } = require("./lib/voipbin-flow");
console.log(createGoRideAiInstructions());
```

Use the prompt as `init_prompt`. A resource request has this shape (replace the model placeholder with an ID returned by VoIPBin's `GET /ai_models`; do not guess a model ID):

```json
{
  "name": "GoRide Nepali Booking Agent",
  "detail": "Collects and confirms GoRide phone ride bookings in Nepali.",
  "engine_model": "<MODEL_ID_FROM_GET_AI_MODELS>",
  "init_prompt": "<OUTPUT_OF_CREATE_GORIDE_AI_INSTRUCTIONS>",
  "tool_names": ["set_variables", "stop_service"],
  "stt_language": "ne-NP"
}
```

If the chosen engine requires a provider key, add `engine_key` through the VoIPBin account's secure configuration process. Do not commit provider keys. Configure a TTS provider and voice that actually support Nepali. VoIPBin's general documentation does not prove that every available STT/TTS provider supports Nepali, so verify this in a test call before using `stt_language: "ne-NP"`. If Nepali is not listed as supported by the selected provider, do not proceed with live booking.

Enable only these AI tools:

- `set_variables`
- `stop_service`

Do not enable every tool. The AI must save the exact variables listed in the prompt. For `set_variables`, set `run_llm: true` so the AI can continue to the next tool call; then call `stop_service` only after the summary has been read and the caller has explicitly confirmed. The flow branches on the string value `true` in `goride_booking_confirmed`.

## Generate the inbound flow JSON

Use this from the repository root after creating the AI resource:

```sh
node - <<'NODE'
const { createGoRideInboundFlow } = require("./lib/voipbin-flow");
const flow = createGoRideInboundFlow({
  aiId: process.env.VOIPBIN_AI_ID,
  publicBaseUrl: process.env.GORIDE_PUBLIC_ORIGIN,
  webhookSecret: process.env.VOIPBIN_WEBHOOK_SECRET
});
process.stdout.write(JSON.stringify(flow, null, 2) + "\\n");
NODE
```

Create the flow in VoIPBin using the generated JSON, then associate it with the inbound number. The flow uses the documented `answer`, `ai_talk`, `branch`, `webhook_send`, `digits_receive`, `talk` and `hangup` actions.

The callback URLs are:

- `POST /api/voice/voipbin/otp/start`
- `POST /api/voice/voipbin/otp/booking`

The flow sends `VOIPBIN_WEBHOOK_SECRET` in the HTTPS JSON body because VoIPBin's documented `webhook_send` action does not expose arbitrary HTTP headers. Keep the flow private to trusted administrators. Do not put this secret in a public repository or browser code. If it is exposed, rotate it immediately.

## Nepal telephone-number and carrier setup

VoIPBin is the PBX/CPaaS software layer; it does not automatically give GoRide a Nepal telephone number or PSTN connectivity.

- **Ncell Business:** Ncell lists SIP IP-PABX under its business mobility services. Ask its enterprise team whether it can provide a SIP trunk or inbound number that can connect to the selected VoIPBin deployment, and confirm authentication, inbound routing, concurrent-call limits, charges and any number-forwarding restrictions. A normal consumer SIM is not automatically a SIP trunk.
- **Nepal Telecom:** NTC's SIP PBX service supports multiple calls on one number, but NTC says the connection is through its private fibre/intranet and is not available over the public internet. This is generally an office/enterprise setup rather than a quick student demo.
- **AirFone:** AirFone advertises a Nepal cloud PBX and Ncell SIP-line setup, and says existing numbers may be connected by forwarding or SIP. Treat it as a provider to evaluate, not a preconfigured GoRide integration: obtain its current written quote and API/webhook documentation, and test Nepali speech recognition and speech output before relying on it. Published pricing can change and its pages show different plan presentations.

Official provider pages:
- Ncell Business mobility services: https://www.ncell.com.np/en/business/mobility-services
- Ncell Business contact: https://www.ncell.com.np/en/business/ncell-business/contact-ncell-business
- Nepal Telecom SIP PBX: https://www.ntc.net.np/services/sip-pbx-service
- AirFone Cloud PBX: https://airfone.app/cloud-pbx
- AirFone pricing: https://airfone.app/pricing

A real number, carrier agreement, account verification/KYC, payment and provider credentials must be arranged by an authorized adult or the hackathon/project organization. Do not publish a public booking number until the carrier and the full call-to-booking path have been tested.

## Cost and deployment reality

The VoIPBin source code is open source, but that does not make a real telephone service free.

- Self-hosting the complete VoIPBin stack needs a Linux x86-64 server, Docker Compose, memory, disk and network access.
- A public Nepal telephone number and PSTN/SIP carrier connection may have charges and must be arranged through an authorized provider.
- VoIPBin's hosted AI sessions, speech recognition and text-to-speech can incur usage charges depending on the configured providers.
- SMS OTP delivery requires a working SMS provider and may incur per-message charges.

This branch therefore provides a free-to-develop integration prototype, not a free public Ncell number or a zero-cost production telephone service. Do not advertise the number until inbound calling, Nepali speech, OTP delivery, booking creation and driver dispatch have all been tested end to end.
