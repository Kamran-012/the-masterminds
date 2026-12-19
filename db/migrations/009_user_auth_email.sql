-- Store the verified Neon Auth email on each GoRide profile.
-- This lets an operator grant roles by editing users.role in Neon while
-- preserving the Neon Auth user ID as the authenticated identity.
alter table users
  add column if not exists email text;

create unique index if not exists users_email_lower_uidx
  on users (lower(email))
  where email is not null and btrim(email) <> '';
