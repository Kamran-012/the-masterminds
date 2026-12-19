-- Optional SMS mode for drivers in areas with weak or no internet.
-- Off by default: the online app flow stays the normal way to get rides.
-- sms_phone is the Nepali mobile number ride offers will be texted to.
alter table driver_status
  add column if not exists sms_mode boolean not null default false,
  add column if not exists sms_phone text;

alter table driver_status drop constraint if exists driver_status_sms_phone_format;
alter table driver_status add constraint driver_status_sms_phone_format
  check (sms_phone is null or sms_phone ~ '^9[0-9]{9}$');

alter table driver_status drop constraint if exists driver_status_sms_mode_needs_phone;
alter table driver_status add constraint driver_status_sms_mode_needs_phone
  check (not sms_mode or sms_phone is not null);

-- One driver per SMS number, so a reply from that number maps to one driver.
create unique index if not exists driver_status_sms_phone_unique
  on driver_status (sms_phone)
  where sms_mode;
