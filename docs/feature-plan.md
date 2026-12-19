# GoRide Assistive Features — Implementation Plan

Planning-only document. No feature code is changed by this pass.

## 1. Codebase reconnaissance

### Stack
- **Runtime:** Node.js `>=20.12.0`, CommonJS (`require`/`module.exports`).
- **Web layer:** built-in `http` module in `server.js` (no Express). Static files served from `public/`.
- **Database:** PostgreSQL via `pg`; connection from `DATABASE_URL` (Neon-style). Baseline schema in `db/schema.sql`; incremental migrations in `db/migrations/NNN_*.sql` applied by `db/migrate.js`.
- **Auth:** Neon Auth (`@neon/auth`) plus legacy admin session cookie. User profiles in `users`.
- **Realtime:** `@neon/realtime` + esbuild bundle (`public/realtime-entry.js` → `public/realtime.js`).
- **Tests:** Node built-in test runner: `npm test` (`node --test`). DB checks: `npm run db:check`, `npm run db:smoke`.
- **ML/LLM infrastructure present:** None of TensorFlow/PyTorch/scikit-learn/XGBoost is installed. Deterministic JS heuristics are used. Optional small-model hook exists in `lib/local-llm.js` (loopback-only OpenAI-compatible endpoint, default model `qwen3.5-0.8b`). Optional OCR hook exists in `lib/local-ocr.js` (loopback-only). No OCR engine is bundled.

### Entry points
- **Server:** `server.js` (HTTP routes + static serving + security headers/rate limiting).
- **App shell:** `public/index.html` + `public/app.js` (passenger/driver/admin views).
- **Admin shell:** `public/admin.html` + `public/admin-console.js`.
- **Assistive UI:** `public/assistive-features.js`, `public/smart-features.js`, `public/local-rag-assistant.js`.
- **DB:** `db/migrate.js`, `db/check.js`, `scripts/db-integrity-smoke.js`.

### Existing module touchpoints already present
- `lib/places.js`, `lib/booking-assistant.js`, `lib/matching.js`, `lib/eta.js`, `lib/demand.js`, `lib/safety.js`, `lib/fraud.js`, `lib/earnings.js`, `lib/support-rag.js`, `lib/document-checker.js`, `lib/local-llm.js`, `lib/local-ocr.js`.
- Assistive DB tables from migration `020_assistive_features.sql`: `place_aliases`, `safety_events`, `fraud_signals`.
- Migration `021_driver_gender.sql`: `driver_applications.gender` for female-driver preference.

### Assistive API routes already wired in `server.js`
- `GET /api/places/suggest`, `POST /api/places/resolve`
- `POST /api/eta`
- `POST /api/assistant/booking`
- `POST /api/support/answer`
- `GET /api/admin/rides/:id/candidates` (driver matching)
- Admin ops endpoints for demand/safety/fraud/earnings surfaces (see `public/admin-console.js`).

## 2. Feature-by-feature plan

Legend: **LLM** = small LLM (Qwen3.5-0.8B) where marked Yes; **Rules** = deterministic heuristics; **Optional LLM** = LLM only rephrases, never decides.

### 1. Booking assistant — Qwen3.5-0.8B (Yes)
- **Module:** `lib/booking-assistant.js` (`parseBooking`, `replyWithModel`).
- **Routes:** `POST /api/assistant/booking`.
- **UI:** `public/assistive-features.js` (`initBookingAssistant`), `public/index.html` assistive panel.
- **Dependencies:** `lib/places.js` for place resolution; `lib/local-llm.js` for optional reply rewrite.
- **Data/model:** reads `place_aliases`; no new tables. LLM only rewrites reply text, never extracted fields.
- **Gaps/risks:** LLM disabled unless loopback endpoint configured; deterministic parser is the source of truth.

### 2. Pickup-point assistant — Place aliases + geo matching (Optional)
- **Module:** `lib/places.js` (`createPlaceIndex`, `resolve`, `resolveTrip`, `distanceKm`, `suggest`).
- **Routes:** `GET /api/places/suggest`, `POST /api/places/resolve`.
- **UI:** `public/assistive-features.js` pickup suggestions.
- **Dependencies:** `place_aliases` table (migration 020).
- **Data/model:** `place_aliases(alias, place_name, area, lat, lng, kind)`.
- **Gaps/risks:** Empty index fallback if migration 020 not applied; alias quality drives accuracy.

### 3. Driver matching — Ranking + assignment (No)
- **Module:** `lib/matching.js` (`rankCandidates`, `haversine`).
- **Routes:** `GET /api/admin/rides/:id/candidates`.
- **UI:** `public/admin-console.js` matching tab.
- **Dependencies:** `driver_locations`, `driver_status`, `driver_applications` (gender), `rides`.
- **Data/model:** candidate SQL joins locations/status/applications; `requested_female_driver` on rides; `gender` on applications (migration 021).
- **Status:** Matching now aggregates each driver's average passenger rating from completed rides with ratings; unrated drivers still default to 4. Assignment execution (offer/accept) remains separate from ranking.

### 4. ETA prediction — Regression (No; lightweight linear fit)
- **Module:** `lib/eta.js` (`predict`, `fitModel`, `congestion`).
- **Routes:** `POST /api/eta`.
- **UI:** `public/assistive-features.js` ETA line.
- **Dependencies:** completed rides with `started_at`/`completed_at`; `lib/places.js` for distance.
- **Data/model:** in-memory model fitted per request from last 200 completed rides; no persisted model artifact.
- **Gaps/risks:** Needs sufficient completed trips (>=5 samples per vehicle) before fitted speeds replace defaults; no XGBoost available, so stays linear.

### 5. Demand forecasting — Time-series / gradient boosting (No)
- **Module:** `lib/demand.js` (`bucketRides`, `forecastDemand`, `linearTrend`).
- **Routes:** admin ops demand endpoint (consumed by `public/admin-console.js` / `public/smart-features.js`).
- **UI:** `public/smart-features.js` demand insights.
- **Dependencies:** rides with `created_at`, `pickup`/area.
- **Data/model:** in-memory moving-average + linear trend; no persisted model.
- **Gaps/risks:** No GBM library; lightweight trend only; area derived from pickup text.

### 6. Safety monitoring — GPS rules + anomaly detection (No)
- **Module:** `lib/safety.js` (`detectAnomalies`, `pointToSegmentKm`, `haversineKm`).
- **Routes:** admin safety scan endpoint storing `safety_events`.
- **UI:** `public/admin-console.js` risk & safety tab.
- **Dependencies:** `safety_events` table (migration 020); ride pings/location history.
- **Data/model:** `safety_events(ride_id, kind, severity, detail, created_at)`.
- **Gaps/risks:** No speed sensor data in DB; relies on reported `speedKmh` in pings; rule thresholds are static.

### 7. Fraud detection — Rules + anomaly detection (No)
- **Module:** `lib/fraud.js` (`detectSignals`, `summarizeActivity`).
- **Routes:** admin fraud scan endpoint storing `fraud_signals`.
- **UI:** `public/admin-console.js`.
- **Dependencies:** `fraud_signals` table (migration 020); rides/declines/ratings aggregates.
- **Data/model:** `fraud_signals(subject_phone, level, score, signals, created_at)`.
- **Gaps/risks:** `ratings` aggregation depends on ride rating fields; fast-completion uses ride timestamps.

### 8. Driver earnings coach — SQL + forecasting (Optional)
- **Module:** `lib/earnings.js` (`coachEarnings`).
- **Routes:** `GET /api/insights/earnings`.
- **UI:** `public/assistive-features.js` earnings panel.
- **Dependencies:** completed rides with `driver_earning`, `commission`, `completed_at`, pickup area.
- **Data/model:** pure aggregation/projection; no ML.
- **Gaps/risks:** Optional LLM could rephrase suggestions; projection is linear and only uses recent window.

### 9. Support assistant — RAG + Qwen3.5-0.8B (Yes)
- **Module:** `lib/support-rag.js` (`retrieve`, `answer`).
- **Routes:** `POST /api/support/answer`.
- **UI:** `public/local-rag-assistant.js` (browser widget) + API.
- **Dependencies:** static help corpus in `CORPUS`; optional `lib/local-llm.js` rewrite.
- **Data/model:** no DB tables; retrieval is keyword/synonym based.
- **Gaps/risks:** No vector store/embeddings; LLM only rewrites, retrieval stays rules-based.

### 10. Document checker — Local OCR + validation rules (Optional)
- **Module:** `lib/document-checker.js` (`checkApplication`, OCR hook).
- **Routes:** application validation path (admin/driver flow).
- **UI:** `public/assistive-features.js` document check.
- **Dependencies:** `lib/local-ocr.js` (loopback OCR endpoint); driver application fields.
- **Data/model:** no new tables; validates licence/plate/QR bytes/plan.
- **Gaps/risks:** OCR disabled by default; no bundled OCR engine; OCR only cross-checks licence digits.

## 3. Required dependencies (package-level)
- Already present: `pg`, `@neon/auth`, `@neon/realtime`, `esbuild`.
- **No new npm dependency required** for the deterministic features.
- Optional runtime (not an npm dep): loopback OpenAI-compatible server serving Qwen3.5-0.8B for booking/support reply rewrites.
- Optional runtime: loopback OCR service for document checker.
- Not available and intentionally not added: XGBoost/scikit-learn/TensorFlow; keep lightweight JS models.

## 4. Ordered implementation sequence
1. Apply/verify migrations `020_assistive_features.sql` and `021_driver_gender.sql` (`npm run db:migrate`, `npm run db:check`).
2. Implement/verify pure libs: `places` → `booking-assistant` → `matching` → `eta` → `demand` → `safety` → `fraud` → `earnings` → `support-rag` → `document-checker`.
3. Wire API routes in `server.js` (places, eta, assistant booking, support answer, admin candidates, admin safety/fraud/demand endpoints).
4. Wire UI in `public/assistive-features.js`, `public/smart-features.js`, `public/admin-console.js`, `public/local-rag-assistant.js`.
5. Add optional LLM/OCR env hooks (`GORIDE_LOCAL_LLM_URL`, `GORIDE_OCR_URL`) with loopback-only guard.
6. Tests: unit tests per lib + security tests; DB smoke.
7. UI/UX polish and visual verification.

## 5. Gaps/risks summary
- No ML libraries; models are heuristic/linear and need data volume.
- LLM and OCR are optional and disabled by default; deterministic fallbacks always run.
- Driver ratings are aggregated from completed rides; unrated drivers default to 4.
- Safety speed checks depend on client-reported speed.
- Gender is self-reported.
- Demand/ETA models are recomputed per request (no persistence).

## 6. Verification commands
- `npm test`
- `npm run db:check`
- `npm run db:smoke`
- `node --check server.js`
- Boot: `APP_PORT=3107 HOST=127.0.0.1 node server.js`