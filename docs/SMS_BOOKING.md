# Booking a ride by SMS

For riders with a basic phone and no internet. They text one message the way they'd say it,
and GoRide books, asks one question, or hands over to a person.

| Rider texts | GoRide replies | What happens |
|---|---|---|
| `Rani Mandir pachhadi bata Traffic Chowk bike` | `GoRide: Rani Mandir pachhadi bata Traffic Chowk samma, Bike NPR 100. Ride ID R-…. Driver khojdai chhaun, aaune bela SMS aauchha. Radda garna 0 pathaunus.` | Booked like a phone call (`booking_source = 'phone'`) and dispatched. The usual "driver accepted" SMS follows. |
| `Koshi hospital jane` | `GoRide: Koshi Hospital jane, kaha bata? Yesari pathaunus: <thau> bata Koshi Hospital` | Nothing booked. The rider sends the whole request again. |
| `Shiv Mandir bata airport` | `GoRide: Pickup kun thau ho? 1) … 2) … 3) …. Sahi thau ko naam rakhera pura feri pathaunus.` | Nothing booked; the closest places are listed. |
| `mero sathi ko ghar bata college` | `GoRide: "…" thau bujhina. … Hamro team le pani phone garna sakchha.` | Logged as a hand-over (`[sms-booking] hand over to a person`). |
| `0` | `GoRide: Ride R-… radda bhayo. …` | Cancels this number's phone ride while it is still searching for a driver. |
| `help`, `?`, `namaste` | How to write a request. | — |

Bike, auto (tempo, rickshaw) or car can be written anywhere in the message; Bike is the default. Payment is cash.

**Rules.** The ride is booked only when the place AI is at least 80% sure of both ends and both are `matched`
(`lib/sms-booking.js`, `BOOK_FROM`). Below 50% an end counts as not understood. No conversation state is kept:
every reply that needs more asks the rider to send the full request again, so it works on any number of server
instances without a new table.

## Gateway contract

Point the SMS gateway's inbound webhook (the number riders text) at:

```http
POST /api/sms/inbound
Authorization: Bearer <VOICE_BOOKING_WEBHOOK_SECRET>
Content-Type: application/json

{ "from": "98XXXXXXXX", "text": "Rani Mandir pachhadi bata Traffic Chowk bike", "messageId": "gateway-unique-id" }
```

- `from` is the sender's Nepal mobile number (local or +977). The gateway vouches for it, so it counts as verified.
- `messageId` must be unique per inbound SMS. Retries with the same ID don't book twice (`voice_call_id = "sms:" + messageId`).
- GoRide sends the reply itself through `lib/sms.js` (`SMS_PROVIDER=kusha`). Send `"sendReply": false` if the gateway
  replies on its own; the response always includes the reply text:

```json
{ "ok": true, "action": "book", "reason": null, "reply": "GoRide: …", "rideId": "R-…", "smsSent": true }
```

`action` is `book`, `ask`, `handoff`, `cancel` or `help`.

## Demo without a gateway

`POST /api/sms/preview` with `{ "text": "…" }` returns the reply GoRide would send. It books nothing, sends nothing,
needs no token, and is rate limited like `/api/places/understand`. The **SMS** tab on `/place-ai.html` uses it.

## What's still needed for real texts

1. An inbound SMS number in Nepal whose gateway can call a webhook (for example a Sparrow SMS short code), or the
   phone gateway below.
2. `VOICE_BOOKING_WEBHOOK_SECRET` (32+ characters), `SMS_PROVIDER=kusha` and `KUSHA_SMS_API_TOKEN` in Vercel.

## Phone gateway (an Android phone as the SMS number)

For a demo, or until a shortcode is approved, an Android phone (5.0 or newer) with an NTC or Ncell SIM can be
GoRide's SMS number. It runs **SMS Gateway for Android** (sms-gate.app, free, open source) in **Cloud** mode.
Riders and drivers text the phone's number; the phone forwards each text to GoRide, and GoRide's replies go
out from the same SIM at that SIM's normal SMS cost.

Riders start the text with **GR**: `GR Traffic Chowk bata Koshi Hospital bike`. A lone `0` cancels while a
phone or SMS ride is still waiting for a driver. Replies that ask the rider to send again remind them of `GR`.

**Personal phone.** The phone forwards *every* text it receives, bank codes and personal messages included.
GoRide reads a text only when it starts with `GR`/`GoRide`, or is a lone `0` from a number with a waiting ride.
Everything else gets a 200 and is dropped: its body and sender are not logged, stored or answered. Texts from
names such as banks are dropped without touching the database. A spare SIM is still better: put it in the second
slot and set `SMSGATE_SIM_NUMBER`, and texts to the other SIM are dropped too.

### Environment variables (set in Vercel, never in the repo)

| Name | Value |
| --- | --- |
| `SMS_PROVIDER` | `smsgate` (sends every GoRide SMS, OTPs included, from the phone) |
| `SMSGATE_USERNAME` | Username on the app's Home tab (Cloud server section) |
| `SMSGATE_PASSWORD` | Password on the app's Home tab |
| `SMSGATE_WEBHOOK_SIGNING_KEY` | Settings > Webhooks > Signing Key in the app (16+ characters) |
| `SMSGATE_SIM_NUMBER` | Optional: `1` or `2`, the SIM slot GoRide uses for sending and reading |

Kusha keeps working as before: `SMS_PROVIDER=kusha` with `KUSHA_SMS_API_TOKEN`. `/api/sms/inbound` is unchanged.

### Setting up the phone

1. Install SMS Gateway for Android from sms-gate.app and allow it to send and read SMS.
2. Turn on **Cloud server**, then **Online**. The Home tab shows the username and password.
3. In Settings > Webhooks, copy the **Signing Key**. Put the three values in Vercel and redeploy.
4. Register the webhook once from a computer (Basic auth with the app's username and password):

   ```bash
   curl -X POST -u "$SMSGATE_USERNAME:$SMSGATE_PASSWORD" -H "Content-Type: application/json" \
     -d '{ "url": "https://the-masterminds.vercel.app/api/sms/gateway", "event": "sms:received" }' \
     https://api.sms-gate.app/3rdparty/v1/webhooks
   ```

5. Keep the phone on the charger and online, and turn off battery saving for the app.
6. From another phone, text `GR help` to the gateway phone. The reply should arrive within a few seconds.

`POST /api/sms/gateway` checks `X-Signature` (HMAC-SHA256 of the raw body plus `X-Timestamp`, within 5 minutes).
GoRide texts are limited to 10 per number per 10 minutes. While the database is down the route answers 503,
so the phone retries the text later.

## Driver SMS mode (optional)

For drivers in places with weak or no internet. It is off by default; the online app flow is unchanged.

- On the driver dashboard, **SMS mode** turns it on or off, and **Number for SMS ride offers** sets where offers
  go. With no number given, the driver's account phone is used.
- `POST /api/driver/sms-mode` with `{ "enabled": true, "phone": "98XXXXXXXX" }` (drivers only). `phone` is optional.
  `GET /api/state` returns `driver.smsMode` and `driver.smsPhone`.
- Stored on `driver_status` (`sms_mode`, `sms_phone`, migration `035_driver_sms_mode.sql`). One driver per SMS number.

Not built yet: texting ride offers to these drivers, and reading their `1` (accept) or `2` (skip) replies.
