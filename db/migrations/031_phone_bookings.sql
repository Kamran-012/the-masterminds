-- Distinguish telephone bookings from app bookings without changing ride history.
alter table rides
  add column if not exists booking_source text not null default 'app'
    check (booking_source in ('app', 'phone')),
  add column if not exists voice_call_id text;

create unique index if not exists rides_voice_call_id_unique
  on rides (voice_call_id)
  where voice_call_id is not null;

create index if not exists rides_phone_bookings_recent
  on rides (created_at desc)
  where booking_source = 'phone';

alter table rides add column if not exists voice_passenger_name text;
