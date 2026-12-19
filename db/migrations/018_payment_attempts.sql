-- Ledger for payment attempts. No gateway is connected yet; this records intent,
-- provider references and outcomes so a real provider can be added without a
-- schema change. Amounts are stored in the smallest sensible unit (NPR rupees
-- with two decimals) and can never be negative.

create table if not exists payment_attempts (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid references users(id) on delete set null,
  application_id     text references driver_applications(id) on delete set null,
  ride_id            text references rides(id) on delete set null,
  purpose            text not null check (purpose in ('subscription', 'ride_fare', 'refund')),
  provider           text not null,
  provider_reference text,
  amount             numeric(12, 2) not null check (amount >= 0),
  currency           text not null default 'NPR' check (currency ~ '^[A-Z]{3}$'),
  status             text not null default 'pending'
                       check (status in ('pending', 'authorized', 'captured', 'failed', 'refunded', 'cancelled')),
  idempotency_key    text not null check (char_length(idempotency_key) between 8 and 200),
  failure_reason     text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint payment_attempts_idempotency_key_uidx unique (idempotency_key),
  constraint payment_attempts_outcome_check
    check (status <> 'failed' or failure_reason is not null)
);

create index if not exists payment_attempts_application_idx
  on payment_attempts (application_id, created_at desc);
create index if not exists payment_attempts_user_idx
  on payment_attempts (user_id, created_at desc);
