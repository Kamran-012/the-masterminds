-- Safe phone-verified linking for existing GoRide profiles.
-- OTP values are never stored; only keyed digests and short-lived challenge metadata are persisted.
create table if not exists account_link_requests (
  id uuid primary key,
  auth_user_id text not null,
  target_user_id uuid references users(id) on delete set null,
  phone text not null,
  otp_hash text not null,
  status text not null default 'pending'
    check (status in ('pending', 'unmatched', 'rate_limited', 'revoked', 'expired', 'consumed')),
  attempts integer not null default 0 check (attempts between 0 and 5),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz
);

create index if not exists account_link_requests_auth_created_idx
  on account_link_requests (auth_user_id, created_at desc);
create index if not exists account_link_requests_phone_created_idx
  on account_link_requests (phone, created_at desc);
create unique index if not exists account_link_requests_target_pending_uidx
  on account_link_requests (target_user_id)
  where status = 'pending';

create table if not exists account_link_audit (
  id bigserial primary key,
  actor_auth_user_id text not null,
  target_user_id uuid references users(id) on delete set null,
  challenge_id uuid references account_link_requests(id) on delete set null,
  action text not null check (action in (
    'requested', 'request_unmatched', 'rate_limited', 'delivery_failed',
    'invalid_code', 'expired', 'verification_rejected', 'linked',
    'admin_linked', 'admin_link_rejected'
  )),
  detail text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists account_link_audit_actor_created_idx
  on account_link_audit (actor_auth_user_id, created_at desc);
create index if not exists account_link_audit_target_created_idx
  on account_link_audit (target_user_id, created_at desc);
