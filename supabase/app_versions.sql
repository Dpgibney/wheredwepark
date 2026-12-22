-- ============================================================
-- Where'd We Park — How many people use each app version
-- Read-only: run it in the Supabase SQL Editor any time.
--
-- Counts each person once per platform, by the device they used last.
-- Every request names the app's build (iPhones do so on their own,
-- Android through lib/supabase.ts), and Supabase keeps it with the
-- sign-in, updating it about once an hour while the app is in use.
-- Signing out deletes the record. Android builds from before
-- lib/supabase.ts named the build show no number.
--
-- To retire a version once nobody has used it for a while:
--   1. raise min_build in app_min_versions, so that anyone who comes
--      back is asked to update (iPhone builds before 46 don't check)
--   2. delete its file in scripts/release-check/releases
--   3. remove what only that version needed
-- ============================================================

with sign_ins as (
  select user_id,
         case when user_agent like 'okhttp/%' or user_agent like '%(android)' then 'android'
              when user_agent like 'wheredwepark/%' then 'ios' end as platform,
         substring(user_agent from '^wheredwepark/([0-9]+)')::int as build,
         coalesce(refreshed_at at time zone 'utc', created_at) as last_used
  from auth.sessions
),
latest as (
  select distinct on (user_id, platform) *
  from sign_ins
  where platform is not null
  order by user_id, platform, last_used desc
)
select platform,
       build,
       count(*) filter (where last_used > now() - interval '30 days') as people_last_30_days,
       count(*) filter (where last_used > now() - interval '90 days') as people_last_90_days,
       count(*) as people,
       max(last_used)::date as last_used
from latest
group by platform, build
order by platform desc, build desc nulls last;
