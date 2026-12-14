-- Posting to the customer's own Instagram and Facebook Page from scoutweb.one
-- (scout-web lib/meta). An account belongs to an agent (browser profile), so a
-- workspace can have one per agent. It is made with a token the customer enters
-- for that agent.
--
--   meta_accounts  what members may see: which accounts, on or off, what is wrong.
--                  Purging a deleted agent takes its account and token with it.
--   meta_tokens    encrypted by scout-web (AES-GCM) before they land here. No
--                  policies: only the service role reads or writes them.
--   meta_pictures  pictures for posts, already in a shape Instagram takes.
--   meta_posts     one row per post and network. A row is made when a
--                  person approves the post; drafts stay in the chat.
--   meta-posts     private bucket, objects at <org_id>/<uuid>.jpg. Meta gets a
--                  link that works for an hour.
--
-- Members can read their workspace's rows and write none.
--
-- Run before the site that uses it is deployed. The site before that keeps
-- working: nothing here changes what it uses.

create table if not exists public.meta_accounts (
  profile_id text primary key references public.browser_profiles(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  -- Which of Meta's two sign-ins the token is from. An Instagram one can't post to Facebook.
  kind text not null check (kind in ('instagram', 'facebook')),
  instagram_id text,
  instagram_name text,
  page_id text,
  page_name text,
  enabled boolean not null default true,
  -- Set when Meta stops accepting the token, as a short code.
  broken text check (char_length(broken) <= 40),
  -- Null: Meta didn't say, or it doesn't expire.
  expires_at timestamptz,
  -- When to renew the token next. Null: it can't be renewed here.
  renew_at timestamptz,
  connected_by uuid,
  connected_at timestamptz not null default now(),
  check (instagram_id is not null or page_id is not null)
);
create index if not exists meta_accounts_org_idx on public.meta_accounts (org_id);

create table if not exists public.meta_tokens (
  profile_id text primary key references public.browser_profiles(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  access_token text not null,
  updated_at timestamptz not null default now()
);
create index if not exists meta_tokens_org_idx on public.meta_tokens (org_id);

create table if not exists public.meta_pictures (
  id uuid primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  path text not null unique check (char_length(path) <= 200),
  width integer not null check (width between 320 and 4096),
  height integer not null check (height between 1 and 4096),
  created_by uuid,
  created_at timestamptz not null default now(),
  check (split_part(path, '/', 1) = org_id::text)
);
create index if not exists meta_pictures_org_idx on public.meta_pictures (org_id, created_at desc);

create table if not exists public.meta_posts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  -- The card in New chat it was approved on, so pressing twice makes one.
  ref uuid not null,
  -- The agent whose account it goes out from. No foreign key: the list keeps what was posted after an agent is gone.
  profile_id text not null check (char_length(profile_id) between 1 and 100),
  network text not null check (network in ('instagram', 'facebook')),
  -- The account it was approved for. It never goes to another one.
  account_id text not null,
  account_name text not null,
  caption text not null default '' check (char_length(caption) <= 2200),
  picture_id uuid not null references public.meta_pictures(id),
  ai_label boolean not null default false,
  status text not null default 'scheduled' check (status in ('scheduled', 'publishing', 'posted', 'failed', 'cancelled')),
  due_at timestamptz not null,
  created_at timestamptz not null default now(),
  -- A post is saved by a person pressing Post now or Schedule, so every row has them.
  approved_by uuid not null,
  approved_at timestamptz not null,
  -- The worker's own: who holds the post, when it may be picked up again, and how far it got.
  claim uuid,
  next_try_at timestamptz,
  tries integer not null default 0,
  container_id text,
  -- Set just before Meta is asked to publish. From then on a lost answer means "look", not "send again".
  sent_at timestamptz,
  send_again boolean not null default false,
  media_id text,
  link text,
  posted_at timestamptz,
  error text check (char_length(error) <= 40),
  error_detail text check (char_length(error_detail) <= 300),
  unique (org_id, ref, network)
);
create index if not exists meta_posts_org_idx on public.meta_posts (org_id, created_at desc);
create index if not exists meta_posts_picture_idx on public.meta_posts (picture_id);
create index if not exists meta_posts_due_idx on public.meta_posts (due_at) where status = 'scheduled';
create index if not exists meta_posts_open_idx on public.meta_posts (next_try_at) where status = 'publishing';

alter table public.meta_accounts enable row level security;
alter table public.meta_tokens enable row level security;
alter table public.meta_pictures enable row level security;
alter table public.meta_posts enable row level security;

revoke all on public.meta_accounts, public.meta_tokens, public.meta_pictures, public.meta_posts from anon, authenticated;
grant select on public.meta_accounts, public.meta_pictures, public.meta_posts to authenticated;
grant all on public.meta_accounts, public.meta_tokens, public.meta_pictures, public.meta_posts to service_role;

drop policy if exists meta_accounts_select on public.meta_accounts;
create policy meta_accounts_select on public.meta_accounts for select to authenticated using (public.is_org_member(org_id));
drop policy if exists meta_pictures_select on public.meta_pictures;
create policy meta_pictures_select on public.meta_pictures for select to authenticated using (public.is_org_member(org_id));
drop policy if exists meta_posts_select on public.meta_posts;
create policy meta_posts_select on public.meta_posts for select to authenticated using (public.is_org_member(org_id));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('meta-posts', 'meta-posts', false, 8388608, array['image/jpeg'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------------
-- Hands one due post to one worker. Two workers asking at once get different
-- posts. A worker that went away loses its post after 10 minutes (the site's
-- server never runs longer than 5); the next one sees how far it got.
create or replace function public.claim_meta_post()
returns setof public.meta_posts
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.meta_posts p
     set status = 'publishing', claim = gen_random_uuid(), next_try_at = now() + interval '10 minutes', tries = p.tries + 1
   where p.id = (
     select id from public.meta_posts
      where (status = 'scheduled' and due_at <= now()) or (status = 'publishing' and next_try_at <= now())
      order by due_at
      limit 1
      for update skip locked)
  returning p.*;
$$;
revoke all on function public.claim_meta_post() from public, anon, authenticated;
grant execute on function public.claim_meta_post() to service_role;

-- Agents can take the new role: Posts, the assistant in New chat that prepares them.
alter table public.actor_roles drop constraint if exists actor_roles_role_check;
alter table public.actor_roles add constraint actor_roles_role_check
  check (role in ('sales', 'developer', 'app', 'image', 'video', 'messages', 'posts'));

-- ---------------------------------------------------------------------------
-- Every minute, and only when something is due, asks the site to publish
-- (POST /api/meta/run). The secret is the one the other calls to the site use.
create or replace function private.run_meta_posts()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.meta_posts where status = 'scheduled' and due_at <= now())
     or exists (select 1 from public.meta_posts where status = 'publishing' and next_try_at <= now())
     or exists (select 1 from public.meta_accounts where renew_at <= now() and broken is null) then
    perform net.http_post(
      url := 'https://www.scoutweb.one/api/meta/run',
      body := '{}'::jsonb,
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-hook-secret', (select value from private.app_secrets where name = 'jobs_hook')),
      timeout_milliseconds := 10000);
  end if;
end $$;
revoke all on function private.run_meta_posts() from public, anon, authenticated;

-- cron.schedule replaces a job of the same name, so this can run again.
select cron.schedule('meta_posts', '* * * * *', 'select private.run_meta_posts()');
-- A job every minute leaves 1,440 log rows a day. Keep a week of its own.
select cron.schedule('meta_posts_log', '41 3 * * *',
  $job$delete from cron.job_run_details where jobid in (select jobid from cron.job where jobname = 'meta_posts') and start_time < now() - interval '7 days'$job$);
