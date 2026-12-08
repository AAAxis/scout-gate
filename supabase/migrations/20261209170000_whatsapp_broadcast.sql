-- Twice-daily "hot jobs" posts to a WhatsApp group from the workspace's paired
-- WhatsApp. The first few posts wait for approval in the dashboard. Only the
-- server (service role) reads or writes these; the dashboard goes through
-- /api/broadcast, which checks membership.
create table if not exists public.broadcasts (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  group_jid text,
  group_name text,
  enabled boolean not null default false,
  approvals_left integer not null default 3,
  updated_at timestamptz not null default now()
);
alter table public.broadcasts enable row level security;

create table if not exists public.broadcast_posts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  group_jid text not null,
  text text not null,
  listing_ids uuid[] not null default '{}',
  status text not null default 'pending' check (status in ('pending', 'sent', 'skipped', 'failed')),
  error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists broadcast_posts_org_idx on public.broadcast_posts (org_id, created_at desc);
alter table public.broadcast_posts enable row level security;

-- 10:00 and 18:00 Israel time in winter (UTC+2); the route itself is idempotent per slot.
create extension if not exists pg_cron;
select cron.unschedule('broadcast_jobs') where exists (select 1 from cron.job where jobname = 'broadcast_jobs');
select cron.schedule('broadcast_jobs', '0 8,16 * * *', $$
  select net.http_post(
    url := 'https://www.scoutweb.one/api/broadcast/run',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-hook-secret', (select value from private.app_secrets where name = 'jobs_hook')),
    timeout_milliseconds := 10000);
$$);
