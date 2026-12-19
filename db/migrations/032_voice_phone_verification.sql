-- Short-lived OTP challenges for VoIPBin phone bookings.
-- Store only an HMAC digest; never persist the plaintext code.
create table if not exists voice_phone_verifications (
  call_id text primary key,
  phone text not null,
  otp_hash text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0 check (attempts >= 0 and attempts <= 5),
  verified_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists voice_phone_verifications_phone_recent
  on voice_phone_verifications (phone, created_at desc);
