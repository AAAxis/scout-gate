-- "Search finished" in Scout Web's Telegram chat bot.
--
-- One Telegram message can start several searches (one lead_jobs row per
-- network). telegram_search_runs remembers which belong together, so the bot
-- can say "Search finished: N found" once, when the last one closes, and its
-- "Show leads" button can name the run in Telegram's 64-byte callback_data.
--
-- Searches are closed by the desktop app, a cloud runner or a cloud phone, all
-- writing lead_jobs directly. So the database tells the site, the same way
-- lead_jobs_jobs_done does (pg_net, secret 'jobs_hook' in private.app_secrets).
--
-- Safe to run again.

create table if not exists public.telegram_search_runs (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  org_id       uuid not null references public.organizations (id) on delete cascade,
  job_ids      uuid[] not null,
  -- Set by the site just before it sends the message, only where it is null:
  -- whoever sets it sends, so a finish is announced once.
  announced_at timestamptz,
  created_at   timestamptz not null default now(),
  constraint telegram_search_runs_jobs_check check (cardinality(job_ids) between 1 and 20)
);

create index if not exists telegram_search_runs_jobs_idx on public.telegram_search_runs using gin (job_ids);
create index if not exists telegram_search_runs_user_idx on public.telegram_search_runs (user_id, created_at desc);
create index if not exists telegram_search_runs_org_idx on public.telegram_search_runs (org_id);

-- Service role only: the bot's webhook writes and reads it.
alter table public.telegram_search_runs enable row level security;
revoke all on public.telegram_search_runs from anon, authenticated;
grant all on public.telegram_search_runs to service_role;

-- Every finished search of a run calls the site, which checks whether the
-- others are done too. Deciding that here would miss the case where the last
-- two close at the same moment and neither sees the other.
create or replace function private.lead_jobs_telegram_done() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  if exists (select 1 from public.telegram_search_runs r where r.job_ids @> array[new.id] and r.announced_at is null) then
    perform net.http_post(
      url := 'https://www.scoutweb.one/api/telegram/search-done',
      body := jsonb_build_object('jobId', new.id),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-hook-secret', (select value from private.app_secrets where name = 'jobs_hook')),
      timeout_milliseconds := 10000);
  end if;
  return new;
exception when others then
  -- A message that can't be sent must never stop a search from closing.
  raise warning 'lead_jobs_telegram_done: %', sqlerrm;
  return new;
end $$;

revoke all on function private.lead_jobs_telegram_done() from public, anon, authenticated;

drop trigger if exists lead_jobs_telegram_done on public.lead_jobs;
create trigger lead_jobs_telegram_done after update of status on public.lead_jobs
  for each row when (new.status in ('done', 'failed') and old.status is distinct from new.status)
  execute function private.lead_jobs_telegram_done();
