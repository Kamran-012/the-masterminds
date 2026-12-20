# GoRide Calls (Android)

A small app for the team's GoRide phone. It replaces the Automate flow in `docs/CALL_RECORDING.md`:

1. When a call rings, it answers at once and, if you chose a greeting, turns on the speaker and plays it so the caller hears it.
2. The phone's own recorder records the call (turn on Phone app > Settings > Record calls > Auto record calls).
3. When the call ends, it finds the newest recording (Recordings/Call on Samsung) and sends it to
   `POST /api/voice/recordings` with the caller's number and the upload secret. GoRide books the ride or
   texts the rider that the call wasn't clear.
4. After GoRide answers 200 it deletes the recording. Busy or offline: it tries again every minute, 5 times.

## Install

The APK is built by the GitHub Actions workflow "GoRide Calls Android app". Open the latest run, download
the `GoRide-Calls-apk` artifact on the phone, unzip it, open `app-debug.apk` and allow installing from your browser
or Files app.

## First open

1. Type the upload secret (the same value as `VOICE_RECORDING_UPLOAD_SECRET` on Vercel).
2. Tap **1. Allow permissions** (Phone, Call logs, Music and audio, Notifications).
3. Tap **2. Allow All files access** and turn it on (to read and delete the recordings).
4. Tap **3. Don't put this app to sleep** and allow it.
5. Tap **Save and start**. A notification stays while it runs.

The log at the bottom shows each call: answered, sent, ride booked or not clear.

Built with plain Android APIs (no libraries). Auto-answer uses `TelecomManager.acceptRingingCall()`, which
Android has deprecated but still allows with the Answer phone calls permission. If a phone refuses it, answer by
hand: the recording is still sent when the call ends.
