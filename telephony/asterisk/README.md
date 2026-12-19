# GoRide keypad-phone IVR (Asterisk + Python AGI)

This is the keypad-only alternative to the VoIPBin conversational AI flow. It is designed for ordinary feature phones: callers hear recorded prompts and press digits; no app, mobile data, speech recognition or touchscreen is required.

## Call flow

1. Caller dials the existing GoRide/Ncell number (the carrier must route/forward the call to this Asterisk PBX).
2. Asterisk answers and runs `agi/goride_ivr.py`.
3. Caller selects pickup and destination from the three-digit location directory, vehicle, payment method and confirms.
4. GoRide sends an SMS OTP to the caller ID. The caller enters the six-digit code using the keypad.
5. The AGI calls GoRide's existing OTP callbacks. The existing backend verifies the OTP, resolves the selected landmarks, quotes the fare, prevents duplicate active bookings, dispatches the ride and sends its existing SMS notifications.

Caller ID alone is not considered proof of ownership. The OTP must succeed before a ride is created.

## Requirements

- Asterisk 18+ on a Linux server reachable from the chosen carrier/SIP trunk.
- Python 3.9+ (standard library only; no pip packages).
- A public HTTPS GoRide API origin.
- GoRide database migration 032 applied.
- A real SMS provider configured on GoRide (`SMS_PROVIDER=kusha` and `KUSHA_SMS_API_TOKEN`).
- A SIP trunk, hosted PBX or provider route that can deliver inbound calls to Asterisk. A personal Ncell SIM does not itself expose cellular audio/DTMF to Python.

## Install

Copy the files to the PBX:

- `agi/goride_ivr.py` → `/var/lib/asterisk/agi-bin/goride_ivr.py`
- `extensions.conf` → include its contents from `/etc/asterisk/extensions.conf`
- `location-codes.json` → `/etc/asterisk/goride-location-codes.json`

Then:

```sh
sudo chmod 755 /var/lib/asterisk/agi-bin/goride_ivr.py
sudo chown asterisk:asterisk /var/lib/asterisk/agi-bin/goride_ivr.py /etc/asterisk/goride-location-codes.json
```

Set these environment variables for the Asterisk service (for example through a systemd drop-in; do not put secrets in this repository):

- `GORIDE_API_BASE_URL=https://YOUR-GORIDE-HOST`
- `VOIPBIN_WEBHOOK_SECRET=<same private value configured on GoRide>`
- `GORIDE_LOCATION_CODES_FILE=/etc/asterisk/goride-location-codes.json`

The current GoRide callback routes use the existing `VOIPBIN_WEBHOOK_SECRET` as their provider webhook secret. This is also accepted by the Asterisk AGI adapter. Keep it secret and rotate it if exposed. The AGI sends it only from the PBX to the GoRide HTTPS API; it is never sent to the caller or stored in the repository.

Restart Asterisk after setting the service environment. Configure the SIP provider's inbound route to enter context `goride-inbound`. Reload the dialplan with `asterisk -rx "dialplan reload"`.

## Nepali audio prompts

Asterisk plays prompt files from its sounds directory. Record Nepali prompts as 8 kHz, mono, 16-bit PCM WAV files (or a format supported by your Asterisk build) and install them under `/var/lib/asterisk/sounds/goride/` without the file extension. Required prompt names:

- `welcome`: “GoRide मा स्वागत छ। नयाँ राइड बुक गर्न तयार हुनुहोस्।”
- `pickup_prompt`: “पहिले पिकअप स्थानको तीन अङ्कको कोड थिच्नुहोस्।”
- `destination_prompt`: “अब गन्तव्य स्थानको तीन अङ्कको कोड थिच्नुहोस्।”
- `enter_location_code`: “तीन अङ्कको स्थान कोड थिच्नुहोस्।”
- `vehicle_prompt`: “बाइकका लागि एक, अटोका लागि दुई, कारका लागि तीन थिच्नुहोस्।”
- `payment_prompt`: “नगदका लागि एक, डिजिटल भुक्तानीका लागि दुई थिच्नुहोस्।”
- `confirm_prompt`: “बुकिङ पक्का गर्न एक, रद्द गर्न दुई थिच्नुहोस्।”
- `otp_sent`: “तपाईंको नम्बरमा पुष्टि कोड पठाइएको छ। छ अङ्कको कोड थिच्नुहोस्।”
- `enter_six_digit_otp`: “एसएमएसमा आएको छ अङ्कको कोड थिच्नुहोस्।”
- `booking_success`: “धन्यवाद। तपाईंको राइड अनुरोध प्राप्त भयो। चालक खोजिँदैछ।”
- `booking_failed`: “पुष्टि हुन सकेन। कृपया फेरि कल गर्नुहोस्।”
- `booking_cancelled`: “बुकिङ रद्द गरियो। धन्यवाद।”
- `location_101` through `location_106`: recordings announcing the place names for the sample codes (add one for every configured code).
- `vehicle_1`, `vehicle_2`, `vehicle_3`: “बाइक”, “अटो”, “कार”.
- `payment_1`, `payment_2`: “नगद”, “डिजिटल भुक्तानी”.
- `invalid_location`, `invalid_choice`, `otp_invalid`, `otp_unavailable`, `service_unavailable`: short Nepali error prompts.

The prompt names above are required assets; they are not bundled recordings. Do not deploy the inbound route until the audio files have been installed and tested.

## Location directory

Edit `location-codes.json` so every value exactly matches a real place name/alias in GoRide's `place_aliases` database. The included Biratnagar codes are starter examples, not proof that those records already exist in the production database. Do not publish codes for places that GoRide cannot resolve. Keep codes unique, three digits long, and distinct for pickup and destination.

## Test

Run the local Python unit tests:

```sh
python3 -m unittest discover -s telephony/asterisk/tests -v
```

Before live use, test with a SIP test endpoint: menu timeouts, invalid codes, OTP expiry and wrong attempts, duplicate call retries, an already-active ride, successful dispatch, SMS delivery, caller ID privacy and multiple concurrent calls.

## Existing Ncell number

The public number can remain your existing Ncell number only if Ncell/provider confirms a supported forwarding or SIP/PBX route from that number to the PBX. A normal consumer SIM cannot be connected directly to AGI. Ask Ncell Business to confirm number compatibility, caller-ID preservation, DTMF mode (RFC 4733/RFC2833 preferred), simultaneous-call limit, forwarding charges and the required business/KYC setup. If Ncell cannot route the existing number, a hosted Nepal PBX may be able to connect it; verify API/webhook compatibility and pricing before signing up.

A responsible adult or project organisation must arrange any telecom account, KYC, carrier contract and payments. This code does not activate call forwarding or provision a phone number.
