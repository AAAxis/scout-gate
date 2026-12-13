-- Helpers in New chat on scoutweb.one: up to three AI helpers read a share of
-- the workspace's leads each, at the same time, and the chat gets one answer.
--
-- One row per job. The site's server does the work after it has answered, so
-- the job goes on when the person closes the tab; the chat reads progress and
-- the result from here through the site.
--
-- A job costs 20 credits, taken when its result is saved. Stopped and failed
-- jobs cost nothing. Keep in step with scout-web lib/plans.ts CREDIT_COSTS.helpers.
--
-- Members can read their workspace's rows and write none.
--
-- Run before the site that uses it is deployed. The site before that keeps
-- working: nothing here changes what it uses.

-- 'video' belongs to chat_videos.sql. It is allowed here too, so the two files
-- can run in either order as long as that one also allows 'helpers'.
alter table public.credit_ledger drop constraint if exists credit_ledger_reason_check;
alter table public.credit_ledger add constraint credit_ledger_reason_check
  check (reason in ('grant', 'expire', 'pack', 'search', 'lead', 'draft', 'refund', 'admin', 'welcome', 'page', 'image', 'video', 'helpers'));

create table if not exists public.helper_jobs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  chat_id uuid not null references public.lead_chats(id) on delete cascade,
  status text not null default 'working' check (status in ('working', 'done', 'stopped', 'failed')),
  -- The chat message it answers. One message, one job, one charge.
  ref text not null check (char_length(ref) between 1 and 200),
  leads integer not null check (leads between 1 and 60),
  -- [{"leads": 20, "status": "working|done|failed", "good": 4}, …]
  helpers jsonb not null default '[]'::jsonb check (jsonb_typeof(helpers) = 'array'),
  -- {"reply": "…", "cards": […]}, once done.
  result jsonb check (octet_length(result::text) <= 524288),
  -- Why it failed, as a short code.
  error text check (char_length(error) <= 40),
  charged integer not null default 0,
  tokens_in integer,
  tokens_out integer,
  created_by uuid,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (org_id, ref)
);

create index if not exists helper_jobs_org_idx on public.helper_jobs (org_id, created_at desc);
create index if not exists helper_jobs_chat_idx on public.helper_jobs (chat_id);
-- One at a time per workspace, whatever the code does.
create unique index if not exists helper_jobs_working_idx on public.helper_jobs (org_id) where status = 'working';

alter table public.helper_jobs enable row level security;
revoke all on public.helper_jobs from anon, authenticated;
grant select on public.helper_jobs to authenticated;
grant all on public.helper_jobs to service_role;
drop policy if exists helper_jobs_select on public.helper_jobs;
create policy helper_jobs_select on public.helper_jobs for select to authenticated using (public.is_org_member(org_id));

-- Opens a job. Returns {"id", "existing"}; the same message gets the same job.
-- Raises HELPERS_BUSY, HELPERS_LIMIT or NO_CREDITS.
create or replace function public.start_helper_job(
  target uuid, p_chat uuid, p_user uuid, p_ref text, p_leads integer, p_helpers jsonb, p_max integer)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  job_id uuid;
begin
  -- One at a time per workspace, so two requests can't pass the limits together.
  perform 1 from public.organizations where id = target for update;
  if not exists (select 1 from public.lead_chats where id = p_chat and org_id = target) then
    raise exception 'no such chat in this workspace' using errcode = '42501';
  end if;
  select id into job_id from public.helper_jobs where org_id = target and ref = p_ref;
  if job_id is not null then
    return jsonb_build_object('id', job_id, 'existing', true);
  end if;

  -- A server that went away never finished its job. None may run longer than 5 minutes.
  update public.helper_jobs set status = 'failed', error = 'LOST', finished_at = now()
    where org_id = target and status = 'working' and created_at < now() - interval '6 minutes';
  if exists (select 1 from public.helper_jobs where org_id = target and status = 'working') then
    raise exception 'HELPERS_BUSY' using errcode = 'P0001';
  end if;
  if (select count(*) from public.helper_jobs where org_id = target and created_at > now() - interval '1 day') >= p_max then
    raise exception 'HELPERS_LIMIT' using errcode = 'P0001';
  end if;
  if coalesce((select monthly + extra from public.credit_wallets where org_id = target), 0) < 20 then
    raise exception 'NO_CREDITS' using errcode = 'P0001';
  end if;

  insert into public.helper_jobs (org_id, chat_id, ref, leads, helpers, created_by)
  values (target, p_chat, p_ref, p_leads, p_helpers, p_user)
  returning id into job_id;
  return jsonb_build_object('id', job_id, 'existing', false);
end $$;

-- Saves the result and charges for it, together or not at all. Returns false
-- when the job was stopped or given up on meanwhile: then nothing is saved or
-- charged. p_charge is false when only part of the work could be delivered.
create or replace function public.finish_helper_job(
  target uuid, p_id uuid, p_result jsonb, p_charge boolean, p_tokens_in integer, p_tokens_out integer)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  job public.helper_jobs;
  paid integer := 0;
begin
  select * into job from public.helper_jobs where id = p_id and org_id = target for update;
  if job.id is null or job.status <> 'working' then
    return false;
  end if;
  if p_charge then
    paid := public._spend_credits(target, 20, 'helpers', job.id::text, false);
    update public.credit_ledger set created_by = job.created_by where org_id = target and reason = 'helpers' and ref = job.id::text;
  end if;
  update public.helper_jobs
     set status = 'done', result = p_result, charged = paid, tokens_in = p_tokens_in, tokens_out = p_tokens_out, finished_at = now()
   where id = job.id;
  return true;
end $$;

-- The site's server only, after it checked membership.
revoke all on function public.start_helper_job(uuid, uuid, uuid, text, integer, jsonb, integer) from public, anon, authenticated;
revoke all on function public.finish_helper_job(uuid, uuid, jsonb, boolean, integer, integer) from public, anon, authenticated;
grant execute on function public.start_helper_job(uuid, uuid, uuid, text, integer, jsonb, integer) to service_role;
grant execute on function public.finish_helper_job(uuid, uuid, jsonb, boolean, integer, integer) to service_role;
