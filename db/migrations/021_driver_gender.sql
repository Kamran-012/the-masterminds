-- Store the driver's self-reported gender so the optional female-driver
-- preference requested on a ride can actually be applied during matching.
-- Previously the preference was recorded but never matched because gender
-- was not persisted anywhere.

alter table driver_applications
  add column if not exists gender text
    check (gender is null or gender in ('male', 'female', 'other', 'prefer_not_to_say'));

create index if not exists driver_applications_gender_idx
  on driver_applications (gender)
  where gender is not null;