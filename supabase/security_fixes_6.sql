-- ============================================================
-- Where'd We Park — Security audit fixes (round 6)
-- Idempotent: safe to run against an existing project.
-- Run this in the Supabase SQL Editor.
--
-- No app release is required: the 1.0 and 1.1 apps and the Siri
-- Shortcut keep working. The 1.0 app shows "—" instead of the
-- address on pending invites (section 4).
-- ============================================================

-- ------------------------------------------------------------
-- 1. Sign-up: don't keep a password that may be someone else's.
--
--    When an email signs up again before it's confirmed, Supabase
--    Auth keeps the first password and emails a new link. Someone
--    could register an address they don't own, wait for its owner to
--    sign up and confirm, and then sign in to the owner's account.
--
--    If a link was sent again after the account was created, clear
--    the password when the email is confirmed. The link still signs
--    the owner in; after that they set a password with "Forgot
--    password". The same goes for someone who signed up twice
--    themselves, since the two cases can't be told apart. (Repeat
--    links are rate limited to one a minute, so a first sign-up never
--    reaches 30 seconds.)
-- ------------------------------------------------------------

create or replace function public.clear_unproven_signup_password()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.email_confirmed_at is null
     and new.email_confirmed_at is not null
     and old.confirmation_sent_at > old.created_at + interval '30 seconds' then
    new.encrypted_password := '';
  end if;
  return new;
end;
$$;

-- Only the auth.users trigger invokes this; no PostgREST caller should reach it.
revoke execute on function public.clear_unproven_signup_password() from public, anon, authenticated;

drop trigger if exists on_auth_user_confirmed on auth.users;
create trigger on_auth_user_confirmed
  before update of email_confirmed_at on auth.users
  for each row execute function public.clear_unproven_signup_password();

-- ------------------------------------------------------------
-- 2. car_shares: a guest can accept an invite, and nothing else.
--
--    The recipient's update policy covers the whole row, and the
--    trigger only pinned car_id and shared_with_user_id. A guest could
--    change the share's id, so the owner's "Remove" (a delete by id)
--    matched nothing while the app showed them as gone; go back to
--    'pending' to look like they never accepted, then accept again;
--    or rewrite the address the owner sees.
--
--    Shares are now only created by invite_to_car, so its limit
--    (section 4) can't be skipped.
-- ------------------------------------------------------------

drop policy if exists "Owners can create shares" on car_shares;
revoke insert, update on car_shares from authenticated;
grant update (status) on car_shares to authenticated;

create or replace function enforce_car_share_update()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.car_id <> old.car_id then
    raise exception 'car_id cannot be modified';
  end if;
  if new.shared_with_user_id <> old.shared_with_user_id then
    raise exception 'shared_with_user_id cannot be modified';
  end if;
  if old.status = 'accepted' and new.status <> 'accepted' then
    raise exception 'an accepted share can only be deleted';
  end if;
  return new;
end;
$$;

-- ------------------------------------------------------------
-- 3. parking_locations: the server records who parked and when.
--
--    Anyone with access can save a spot, but could leave
--    updated_by_user_id naming someone else (who then also gets no
--    parked alert), blank it, or backdate updated_at. Any change to
--    the spot, the name or the time is now stamped with the caller and
--    the current time. Note and photo edits still leave both alone.
-- ------------------------------------------------------------

create or replace function enforce_parking_location_update()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.updated_at := now();  -- the insert policy already checks the name
    return new;
  end if;
  if new.car_id <> old.car_id then
    raise exception 'car_id cannot be modified';
  end if;
  -- Deleting an account clears updated_by_user_id through its foreign key,
  -- with nobody signed in.
  if auth.uid() is null then
    return new;
  end if;
  if (new.latitude, new.longitude, new.updated_by_user_id, new.updated_at)
     is distinct from
     (old.latitude, old.longitude, old.updated_by_user_id, old.updated_at) then
    new.updated_by_user_id := auth.uid();
    new.updated_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists enforce_parking_location_update_trigger on parking_locations;
create trigger enforce_parking_location_update_trigger
  before insert or update on parking_locations
  for each row execute procedure enforce_parking_location_update();

-- ------------------------------------------------------------
-- 4. Invites can't be used to look people up.
--
--    Inviting any registered email showed the owner that person's
--    display name and sign-up date, with no limit on tries.
--
--    a. Owners see a pending invitee's profile only after they accept
--       (step 2 of security_fixes_5.sql). Inviters stay visible to
--       invitees (branch 1), so invite cards keep working.
--    b. At most 20 invites per person per hour.
-- ------------------------------------------------------------

create or replace function user_connected_to_profile(p_profile_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from cars c
    where c.owner_id = p_profile_id
      and (
        c.owner_id = auth.uid()
        or exists (
          select 1 from car_shares cs
          where cs.car_id = c.id and cs.shared_with_user_id = auth.uid()
        )
      )
  ) or exists (
    select 1 from cars c
    join car_shares cs on cs.car_id = c.id
    where c.owner_id = auth.uid()
      and cs.shared_with_user_id = p_profile_id
      and cs.status = 'accepted'
  ) or exists (
    select 1 from parking_locations pl
    where pl.updated_by_user_id = p_profile_id
      and user_has_car_access(pl.car_id)
  );
$$;

-- One row per person who has sent an invite. Only invite_to_car touches it.
create table if not exists invite_limits (
  user_id       uuid primary key references auth.users on delete cascade,
  window_start  timestamptz not null default now(),
  used          integer not null default 1
);

alter table invite_limits enable row level security;
revoke all on invite_limits from anon, authenticated;

create or replace function invite_to_car(p_car_id uuid, p_email text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_email     text := lower(trim(p_email));
  v_recipient uuid;
  v_used      integer;
begin
  if not exists (
    select 1 from cars
    where id = p_car_id and owner_id = auth.uid()
  ) then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  -- Count every try, registered or not, in windows of an hour. Going over
  -- raises, which also undoes the count. PT429: see check_support_rate_limit.
  insert into invite_limits as l (user_id) values (auth.uid())
  on conflict (user_id) do update
    set used = case when l.window_start < now() - interval '1 hour' then 1 else l.used + 1 end,
        window_start = case when l.window_start < now() - interval '1 hour' then now() else l.window_start end
  returning used into v_used;
  if v_used > 20 then
    raise exception 'Too many invites. Please try again in an hour.' using errcode = 'PT429';
  end if;

  select u.id into v_recipient
  from auth.users u
  where lower(u.email) = v_email
    and u.email_confirmed_at is not null
    and u.deleted_at is null
    and u.id <> auth.uid()
  limit 1;

  if v_recipient is null then
    return;
  end if;

  insert into car_shares (car_id, shared_with_user_id, status, invited_email)
  values (p_car_id, v_recipient, 'pending', v_email)
  on conflict (car_id, shared_with_user_id) do nothing;
end;
$$;

revoke all on function invite_to_car(uuid, text) from public;
grant execute on function invite_to_car(uuid, text) to authenticated;
