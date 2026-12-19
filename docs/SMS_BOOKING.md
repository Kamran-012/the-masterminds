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
| `STATUS` | `GoRide: Ride R-… status: accepted. Driver: Bikash, 98XXXXXXXX. Plate: KO 1 PA 1234.` | Shows the state, driver name, phone and plate for this number's active ride. While searching it says `Driver khojdai chhaun.` Without an active ride it says `Aile kunai active ride chhaina.` |
| `help`, `?`, `namaste` | How to write a request, and `STATUS` for ride status. | — |

Bike, auto (tempo, rickshaw) or car can be written anywhere in the message; Bike is the default. Payment is cash.

**Rules.** The ride is booked only when the place AI is at least 80% sure of both ends and both are `matched`
(`lib/sms-booking.js`, `BOOK_FROM`). Below 50% an end counts as not understood. No conversation state is kept:
every reply that needs more asks the rider to send the full request again, so it works on any number of server
instances without a new table.

## SMS-only driver mode

A driver can switch to SMS mode when data is weak. The driver app has an **SMS mode** switch
(`POST /api/driver/sms-mode`), or an approved driver can text:

| Driver texts | What happens |
|---|---|
| `SMS ON` | Turns SMS mode on and the driver online. Ride offers arrive by SMS. If the driver has no location from the last 30 minutes, the reply asks them to open the app once and share location. |
| `SMS OFF` | Turns SMS mode off. Offers arrive in the app only. |
| `OFFLINE` | Stops new offers, cancels pending offers, and clears the live location (same as the app switch). |
| `1` or `1 <rideId>` | Accepts the latest open offer, or the named offer (`lib/sms-booking.js`). |
| `2` or `2 <rideId>` | Skips that offer. Dispatch tries the next driver. |

Offer text: `GoRide: <pickup> bata <destination>, <vehicle>, NPR <fare>. Reply 1 to accept, 2 to skip. Offer <rideId>.`
A driver in SMS mode may have no live app GPS. Dispatch accepts the driver's last known location if it is
at most 30 minutes old and the driver is online. Accepting uses the same ride lock as the app button, so two
drivers cannot win together. The rider still gets the usual confirmation SMS when the ride is accepted.
Accepting a ride sets the driver offline, so after the trip the driver texts `SMS ON` again to go back online.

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

`action` is `book`, `ask`, `handoff`, `cancel`, `status` or `help`.

## Demo without a gateway

`POST /api/sms/preview` with `{ "text": "…" }` returns the reply GoRide would send. It books nothing, sends nothing,
needs no token, and is rate limited like `/api/places/understand`. The **SMS** tab on `/place-ai.html` uses it.

## What's still needed for real texts

1. An inbound SMS number in Nepal whose gateway can call a webhook (for example a Sparrow SMS or Kusha SMS short code).
2. `VOICE_BOOKING_WEBHOOK_SECRET` (32+ characters), `SMS_PROVIDER=kusha` and `KUSHA_SMS_API_TOKEN` in Vercel.
