# GoRide

GoRide is a ride-booking web application prototype for passengers, drivers and administrators. This branch connects the application to PostgreSQL and Neon Auth while retaining the existing GoRide interface and feature work.

## Current application features

- Passenger, driver and admin views with role checks enforced by the server.
- Google, email/password and one-time email code sign-in through Neon Auth.
- Shared PostgreSQL records for users, driver applications, ride requests, ride status and driver availability.
- Driver application review and status history.
- Driver pass instead of a per-trip commission: an approved driver buys a pass to go online and get ride offers, and keeps the whole fare (public/driver-pass.js). No payment gateway yet, so buying activates the pass without collecting money.
  - Bike and Auto / E-rickshaw: NPR 40 a day, NPR 250 a week, NPR 900 a month.
  - Car: NPR 100 a day, NPR 600 a week, NPR 2,000 a month.
- Fares (public/ride-pricing.js), set under Nepal's draft ride-hailing caps (NPR 25/km bike, NPR 55/km car, minimum charge for the first 2 km): Bike NPR 50 for the first 2 km then NPR 20/km; Auto NPR 60 then NPR 22/km; Car NPR 110 then NPR 45/km, on road distance estimated as 1.3 times the straight line.
- Live driver GPS sharing through the authenticated API and Leaflet map.
- Ride chat stored with the ride record and available to its assigned passenger and driver.
- Passenger ride ratings stored in PostgreSQL.
- Automatic driver-area suggestions based on open ride requests and available driver locations.
- Optional nighttime female-driver preference stored with the ride request. It is a preference only; matching must still use verified and available drivers.

## Run locally

Requirements: Node.js 20.12 or newer and a PostgreSQL database.

1. Clone this branch:
   ```bash
   git clone -b integration/neon-database https://github.com/Daksha-tech/GoRide.git
   cd GoRide
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Copy the environment template:
   ```bash
   cp .env.example .env
   ```
4. Fill the required server-side values in `.env` (see the database and authentication setup below).
5. Start GoRide:
   ```bash
   npm start
   ```
6. Open `http://localhost:3000`.

The server binds to `0.0.0.0` by default so another device on the same local network can reach it. Browser GPS access generally requires HTTPS or localhost; a plain HTTP LAN address may not be treated as a secure context.

## Database and authentication setup

Create or select a PostgreSQL database (Neon is supported). In `.env`, configure:

- `DATABASE_URL`: pooled PostgreSQL connection string.
- `DATABASE_URL_UNPOOLED`: direct connection string for migrations, if provided by your database host.
- `NEON_AUTH_BASE_URL`: Neon Auth URL configured for the same Neon project/branch.
- `NEON_AUTH_COOKIE_SECRET`: random secret of at least 32 characters. Generate locally; never commit it.
- `GORIDE_ADMIN_AUTH_USER_IDS`: comma-separated Neon Auth user IDs explicitly authorized for the GoRide admin portal. Never allowlist an email address or a user-controlled value.

### Sign-in and account recovery

Returning passengers and drivers should use the email from their original account. They can continue with Google, enter their password, or choose **Email me a code**. **Forgot password?** sends a separate code for setting a new password. GoRide resolves the profile from the signed Neon session after each method. A matching email in the browser never grants profile access.

For a previously unlinked profile with a matching verified email, choose **Send email code**. Enter the six-digit code in **Link your GoRide account** to keep the original profile, trips and role. The server uses the signed-in email and checks the identity returned by Neon Auth. Existing linked users can sign in directly with their original identity.

New users add a contact number after verifying their email. The number remains unverified. A phone-only profile requires a separate identity check by support before recovery. Never transfer its trips or driver status on the basis of a newly supplied email or contact number.

In Neon Auth, enable Google and email OTP on the same branch as the database. Register the exact public origin as a trusted domain. Google returns to the Neon Auth provider callback, then Neon redirects to `/api/auth/google/callback` on the trusted GoRide origin. The server exchanges the verifier and sends the browser back to `/auth.html` without the verifier. Use dedicated Google OAuth credentials and a custom mail provider before public launch, following the [Neon production checklist](https://neon.com/docs/auth/production-checklist).

### Security settings and administrator setup

1. Apply migration `029_security_controls` with `npm run db:migrate` and verify it with `npm run db:check`. The app database role needs read and write access to `admin_grants` and `auth_rate_limits`. Keep both tables private.
2. In production set `NODE_ENV=production` and `GORIDE_PUBLIC_ORIGIN` to the public HTTPS origin, for example `https://ride.example.com`. If unset, production on Vercel uses `VERCEL_PROJECT_PRODUCTION_URL` and falls back to `VERCEL_URL`. Previews default to their own `VERCEL_URL`. The proxy must preserve the public Host header. Writes require the exact Origin, or a matching Referer if Origin is absent.
3. Create a separate verified Neon Auth account per staff member. Put the immutable IDs in `GORIDE_ADMIN_AUTH_USER_IDS`. Use dedicated staff identities without passenger or driver profiles.
4. Open `/admin` and enter the verified email, password and a unique contact phone on first sign-in. There is no authenticator code: anyone who has a listed staff member's password or sign-in can open the admin panel, so keep staff passwords strong and the list short. A single unlinked legacy admin can be assigned automatically only when there is exactly one allowed identity and one admin profile. Resolve ambiguous legacy assignments with a trusted operator before enabling additional staff.
5. Admin sign-in attempts are limited to 8 per staff account and 8 per IP address every 15 minutes.
6. Remove the retired shared admin name, number, password and session secret from deployment settings. The old cookie cannot authorize a request. Each new grant is valid for up to eight hours within one Neon session. Both logout routes revoke it server-side. To remove staff access, remove their ID and refresh all instances. Revoke their Neon sessions and outstanding database grants before re-enabling the identity.

Authentication counters are shared in Postgres. Admin verification permits eight requests per 15 minutes per client address and per staff ID. Other authentication routes allow 20 requests per minute per address, excluding sign-out. By default the app uses the socket peer. Behind a reverse proxy set `GORIDE_TRUSTED_PROXIES` to the comma-separated addresses of trusted hops only, and configure them to replace or append the verified client address to X-Forwarded-For. Otherwise clients behind a proxy may share a limit.

Customer sign-in and email recovery do not require an SMS provider. The legacy phone API defaults to disabled. Set `SMS_PROVIDER=kusha` with its server-side token only if that API is needed. Mock mode requires explicit `NODE_ENV=test` or `development` and never exposes the code in an API response.

For the end-to-end checks run `npm run e2e:admin-audit` against a **freshly migrated, disposable loopback database**. It creates fixture data and runs three local app processes with a test identity provider.

Then run:

```bash
npm run db:check
npm start
```

The server runs the baseline schema and pending migrations during startup. Migration 012 adds the existing GoRide feature fields for subscription selections, pickup coordinates, chat, ratings and the optional driver preference.

New users can create Passenger or Driver accounts through `/auth.html`. Admin is not a public signup role. Admin access must be configured by the project owner through a controlled server-side process.

## Important limitations

- Subscription selection is stored, but no payment gateway, payment verification or subscription-expiry enforcement is connected.
- Driver hotspot suggestions come from GoRide's own ride history and waiting requests (plus labelled sample trips while history is thin); they are not city-wide forecasts.
- Public map tiles and GPS/geocoding services have usage limits and are not guaranteed production infrastructure.
- The application does not yet provide production-grade dispatch, push notifications, emergency response, route navigation, refunds or verified driver payouts.
- Do not use real identity, licence, financial or passenger data until the deployment has completed a security and privacy review.
- Use HTTPS for any deployment accessible outside localhost.

## Development checks

```bash
npm test
npm run db:check
npm run db:smoke
```

Use a disposable development database or a separate Neon branch for tests. Never commit `.env`, database URLs, Neon Auth secrets or other credentials.


### Optional driver demand insights
The driver demand-insights panel is available only to signed-in driver accounts. To enable it, configure `GEMINI_API_KEY` and a long random `GORIDE_INSIGHTS_ACCESS_TOKEN` as server-side deployment secrets. The driver supplies the private access token in the panel; it is never stored in the repository. Requests contain only up to 10 area labels and aggregate request/driver counts (0–500), not names, phone numbers, exact coordinates, or ride chat. Leave either secret unset to keep this optional feature disabled.

### Driver hotspots and ride pooling
Drivers see the busiest areas for the next hour and waiting riders who can share one auto or car, in English or Nepali. A local retrieval step over GoRide's own ride history picks the evidence, and Gemini (`GEMINI_API_KEY`) explains and orders only those areas; without a key the rules answer is shown. Riders who travel the same route at about the same time get an in-app offer shortly before their usual time to book it as a shared ride, saying when a driver is already heading that way. While ride history is thin, labelled sample trips are used in memory. See [docs/DRIVER_HOTSPOTS.md](docs/DRIVER_HOTSPOTS.md).

### Biratnagar place understanding
`POST /api/places/understand` turns a spoken or typed place description ("Rani Mandir pachhadi", "ट्राफिक चोकबाट कोशी अस्पताल") into coordinates, a confidence score and candidate places, offline and without the database. See [docs/PLACE_AI.md](docs/PLACE_AI.md) for the request and response, and how to rebuild the map data.

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the Open Database License (ODbL) 1.0.

### Book by a plain phone call
A rider with any phone and no internet calls GoRide; the AI answers in Nepali or English, reads the trip and fare back, books on "हो", and GoRide alerts the admin (SMS or Slack/Discord) and the offered drivers. Tonight's demo uses the team phone on speaker with the call desk page ([docs/CALL_BOOKING.md](docs/CALL_BOOKING.md)); a real number where the AI picks up by itself (Twilio or Telnyx) is in [docs/PHONE_LINE.md](docs/PHONE_LINE.md). With no laptop at all, the phone can record calls and upload them for Gemini to read ([docs/CALL_RECORDING.md](docs/CALL_RECORDING.md)). Try a call without any account: `node scripts/phone-line-simulate.js`.
