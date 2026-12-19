-- SMS-only driver mode: a driver with weak or no data gets ride offers by SMS
-- and replies 1 to accept or 2 to skip.
alter table driver_status
  add column if not exists sms_mode boolean not null default false;
