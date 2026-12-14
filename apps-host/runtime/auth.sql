-- Sign-in tables every app gets. Run by the database owner; the app itself can only read and write rows.
create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  name text not null,
  password_hash text not null,
  role text not null default 'member' check (role in ('member', 'owner')),
  created_at timestamptz not null default now()
);
create unique index if not exists users_email_key on auth.users (lower(email));
create table if not exists auth.sessions (
  token_hash text primary key,
  user_id uuid not null references auth.users on delete cascade,
  expires_at timestamptz not null
);
create index if not exists sessions_user_idx on auth.sessions (user_id);
-- One-time links that make the person who opens them the app's owner.
create table if not exists auth.invites (
  token_hash text primary key,
  expires_at timestamptz not null
);
create table if not exists auth.attempts (key text not null, at timestamptz not null default now());
create index if not exists attempts_key_idx on auth.attempts (key, at);
-- Google sign-in (added later, so also for apps made before it). An account has a password, Google, or both.
alter table auth.users add column if not exists google_id text;
alter table auth.users alter column password_hash drop not null;
create unique index if not exists users_google_key on auth.users (google_id);
