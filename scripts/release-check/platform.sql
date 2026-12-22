-- Stand-ins for what Supabase itself provides: just enough for schema.sql to
-- load and for people to be signed in. Definitions match the live project's
-- where the app's rules depend on them (auth.uid, storage.foldername).

create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create role supabase_auth_admin nologin;
create role authenticator login noinherit password 'release-check';
grant anon, authenticated, service_role to authenticator;

create schema extensions;
create extension pgcrypto schema extensions;
grant usage on schema extensions to anon, authenticated, service_role;

-- Sign-in
create schema auth;
grant usage on schema auth to anon, authenticated, service_role, supabase_auth_admin;

create table auth.users (
  id                    uuid primary key default gen_random_uuid(),
  email                 text unique,
  encrypted_password    text,
  email_confirmed_at    timestamptz,
  confirmation_sent_at  timestamptz,
  raw_user_meta_data    jsonb not null default '{}',
  created_at            timestamptz not null default now(),
  deleted_at            timestamptz
);

create function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;

-- Photo storage
create schema storage;
grant usage on schema storage to anon, authenticated, service_role;

create table storage.buckets (
  id                  text primary key,
  name                text not null,
  public              boolean default false,
  file_size_limit     bigint,
  allowed_mime_types  text[]
);

create table storage.objects (
  id          uuid primary key default gen_random_uuid(),
  bucket_id   text references storage.buckets (id),
  name        text,
  owner_id    text,
  created_at  timestamptz default now(),
  unique (bucket_id, name)
);
alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to anon, authenticated, service_role;

create function storage.foldername(name text) returns text[] language sql immutable parallel safe as $$
  select (string_to_array(name, '/'))[1 : array_length(string_to_array(name, '/'), 1) - 1]
$$;

-- Scheduled jobs never run here, and the database webhooks aren't created.
create schema cron;
create function cron.schedule(text, text, text) returns bigint language sql as 'select 1::bigint';
