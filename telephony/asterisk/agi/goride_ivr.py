#!/usr/bin/env python3
"""Asterisk AGI keypad IVR for GoRide. Uses only Python's standard library."""
import json
import os
import re
import sys
import uuid
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

HERE = Path(__file__).resolve().parent
DEFAULT_LOCATIONS = HERE.parent / "location-codes.json"
TIMEOUT_SECONDS = 12


def normalize_nepal_phone(value):
    digits = re.sub(r"\D", "", str(value or ""))
    if digits.startswith("977") and len(digits) == 13:
        digits = digits[3:]
    if not re.fullmatch(r"9\d{9}", digits):
        raise ValueError("Caller ID is not a valid Nepali mobile number")
    return digits


def load_locations(path=None):
    source = Path(path or os.environ.get("GORIDE_LOCATION_CODES_FILE", DEFAULT_LOCATIONS))
    data = json.loads(source.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not data:
        raise ValueError("Location code directory is empty")
    cleaned = {}
    for code, name in data.items():
        if not re.fullmatch(r"\d{3}", str(code)) or not isinstance(name, str) or not name.strip():
            raise ValueError("Each location must have a three-digit code and a place name")
        cleaned[str(code)] = name.strip()
    return cleaned


class Agi:
    def __init__(self, stdin=None, stdout=None):
        self.stdin = stdin or sys.stdin
        self.stdout = stdout or sys.stdout
        self.env = {}
        while True:
            line = self.stdin.readline()
            if not line or line in ("\n", "\r\n"):
                break
            if ":" in line:
                key, value = line.split(":", 1)
                self.env[key.strip()] = value.strip()

    def command(self, value):
        self.stdout.write(value + "\n")
        self.stdout.flush()
        response = self.stdin.readline().strip()
        return response

    def stream(self, prompt):
        self.command('STREAM FILE "{}" ""'.format(prompt))

    def digits(self, prompt, count, timeout=12000):
        response = self.command('GET DATA "{}" {} {}'.format(prompt, timeout, count))
        match = re.search(r"result=(-?\d+)", response)
        if not match:
            return ""
        value = match.group(1)
        return value if value.isdigit() else ""

    def hangup(self):
        self.command("HANGUP")


def post_json(base_url, path, payload):
    url = base_url.rstrip("/") + path
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    request = Request(url, data=body, headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            return json.loads(response.read().decode("utf-8"))
    except (HTTPError, URLError, TimeoutError, json.JSONDecodeError) as error:
        raise RuntimeError("GoRide booking service is unavailable") from error


def run(agi, environ=None):
    environ = environ or os.environ
    base_url = str(environ.get("GORIDE_API_BASE_URL", "")).strip()
    secret = str(environ.get("VOIPBIN_WEBHOOK_SECRET", "")).strip()
    if not base_url.startswith("https://") or len(secret) < 32:
        agi.stream("goride/service_unavailable")
        return 1

    try:
        caller_phone = normalize_nepal_phone(agi.env.get("agi_callerid", ""))
        locations = load_locations(environ.get("GORIDE_LOCATION_CODES_FILE"))
    except (ValueError, OSError, json.JSONDecodeError):
        agi.stream("goride/service_unavailable")
        return 1

    call_id = "asterisk-" + str(uuid.uuid4())
    agi.stream("goride/welcome")
    agi.stream("goride/pickup_prompt")
    pickup_code = agi.digits("goride/enter_location_code", 3)
    agi.stream("goride/destination_prompt")
    destination_code = agi.digits("goride/enter_location_code", 3)
    if pickup_code not in locations or destination_code not in locations or pickup_code == destination_code:
        agi.stream("goride/invalid_location")
        return 1
    agi.stream("goride/location_" + pickup_code)
    agi.stream("goride/location_" + destination_code)

    agi.stream("goride/vehicle_prompt")
    vehicle_digit = agi.digits("goride/choose_one_two_three", 1)
    vehicle = {"1": "Bike", "2": "Auto / E-rickshaw", "3": "Car"}.get(vehicle_digit)
    if not vehicle:
        agi.stream("goride/invalid_choice")
        return 1
    agi.stream("goride/vehicle_" + vehicle_digit)

    agi.stream("goride/payment_prompt")
    payment_digit = agi.digits("goride/choose_one_two", 1)
    payment = {"1": "Cash", "2": "Digital payment"}.get(payment_digit)
    if not payment:
        agi.stream("goride/invalid_choice")
        return 1
    agi.stream("goride/payment_" + payment_digit)

    agi.stream("goride/confirm_prompt")
    confirmation = agi.digits("goride/confirm_one_cancel_two", 1)
    if confirmation != "1":
        agi.stream("goride/booking_cancelled")
        return 0

    booking = {
        "secret": secret,
        "callId": call_id,
        "callerPhone": caller_phone,
        "callerName": "फोनबाट बुकिङ",
        "pickup": locations[pickup_code],
        "destination": locations[destination_code],
        "vehicle": vehicle,
        "payment": payment,
        "bookingConfirmed": "true"
    }
    try:
        started = post_json(base_url, "/api/voice/voipbin/otp/start", booking)
    except RuntimeError:
        agi.stream("goride/service_unavailable")
        return 1
    if not started.get("ok"):
        agi.stream("goride/otp_unavailable")
        return 1

    agi.stream("goride/otp_sent")
    for attempt in range(5):
        otp = agi.digits("goride/enter_six_digit_otp", 6, 45000)
        if not re.fullmatch(r"\d{6}", otp):
            agi.stream("goride/otp_invalid")
            continue
        try:
            result = post_json(base_url, "/api/voice/voipbin/otp/booking", {**booking, "otp": otp})
        except RuntimeError:
            agi.stream("goride/service_unavailable")
            return 1
        if result.get("ok"):
            agi.stream("goride/booking_success")
            return 0
        agi.stream("goride/otp_invalid")
    agi.stream("goride/booking_failed")
    return 1


def main():
    agi = Agi()
    try:
        status = run(agi)
    except Exception:
        # Do not log caller data, OTPs, or webhook secrets to Asterisk logs.
        agi.stream("goride/service_unavailable")
        status = 1
    if status:
        agi.hangup()


if __name__ == "__main__":
    main()
