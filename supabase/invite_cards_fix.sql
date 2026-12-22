-- ============================================================
-- Where'd We Park — Fix: pending invites don't show in the app
-- Idempotent: safe to run against an existing project.
-- Run this in the Supabase SQL Editor. No app release is required.
--
-- The home screen asks for each invite's car together with the car's
-- owner. car_notification_prefs (notifications.sql) links a car to a
-- profile as well, so since it was added the API sees two ways from a
-- car to a profile and refuses the request ("more than one relationship
-- was found for 'cars' and 'profiles'"). The app then shows no invites,
-- and nobody can accept one. Pointing the link at auth.users leaves
-- only the owner.
-- ============================================================

alter table car_notification_prefs drop constraint if exists car_notification_prefs_user_id_fkey;
alter table car_notification_prefs add constraint car_notification_prefs_user_id_fkey
  foreign key (user_id) references auth.users (id) on delete cascade;

notify pgrst, 'reload schema';
