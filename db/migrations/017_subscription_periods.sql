-- Track the period of a driver subscription selection so expiry can be reported.
-- No payment gateway is connected yet: these columns describe the selected plan,
-- not a settled payment (see payment_attempts in migration 018).

alter table driver_applications
  add column if not exists subscription_started_at timestamptz,
  add column if not exists subscription_expires_at timestamptz,
  add column if not exists subscription_status text not null default 'inactive';

alter table driver_applications
  add constraint driver_applications_subscription_status_check
    check (subscription_status in ('inactive', 'active', 'expired')) not valid,
  add constraint driver_applications_subscription_period_check
    check (subscription_expires_at is null or subscription_started_at is not null) not valid,
  add constraint driver_applications_subscription_order_check
    check (subscription_expires_at is null or subscription_expires_at > subscription_started_at) not valid;

alter table driver_applications validate constraint driver_applications_subscription_status_check;
alter table driver_applications validate constraint driver_applications_subscription_period_check;
alter table driver_applications validate constraint driver_applications_subscription_order_check;

-- Backfill: the free demo plan never expires; paid plans get one period from the
-- last application update. Only approved applications count as active.
update driver_applications
   set subscription_started_at = coalesce(subscription_started_at, updated_at, created_at),
       subscription_expires_at = case
         when subscription_plan = 'demo_free' then null
         when subscription_plan like '%daily'   then coalesce(updated_at, created_at) + interval '1 day'
         when subscription_plan like '%weekly'  then coalesce(updated_at, created_at) + interval '7 days'
         when subscription_plan like '%monthly' then coalesce(updated_at, created_at) + interval '1 month'
         when subscription_plan like '%yearly'  then coalesce(updated_at, created_at) + interval '1 year'
         else null
       end
 where subscription_started_at is null;

update driver_applications
   set subscription_status = case
         when subscription_plan = 'demo_free' then 'active'
         when status = 'approved' then 'active'
         else 'inactive'
       end
 where subscription_status = 'inactive';

update driver_applications
   set subscription_status = 'expired'
 where subscription_status = 'active'
   and subscription_expires_at is not null
   and subscription_expires_at <= now();

create index if not exists driver_applications_subscription_expiry_idx
  on driver_applications (subscription_expires_at)
  where subscription_status = 'active';
