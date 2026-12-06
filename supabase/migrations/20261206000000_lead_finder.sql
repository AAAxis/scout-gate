-- Lead finder: describe the customers you want in a chat on scoutweb.one, the
-- AI turns that into a social-network search, and the Scout Web app runs the
-- search in one of the workspace's signed-in browser profiles. The posts it
-- finds land here as leads.
--
-- Four tables, all scoped by org_id exactly like profiles and profile_notes:
-- every member of a workspace sees and works every row of that workspace.
--
--   lead_briefs  one business analysis per workspace (from holylabs.net/sales
--                or written on the site). The AI uses it as context.
--   lead_chats   the search conversations, turns kept as jsonb.
--   lead_jobs    one search to run. The website inserts it 'queued'; the
--                desktop app claims it ('running'), runs it, and closes it
--                ('done' / 'failed'). Realtime carries the insert to the app.
--   leads        what a search found. dedupe_key keeps a post found twice
--                from becoming two leads (and an archived one from coming back).
--
-- Who may search is a plan question, answered here and not only on the site:
-- lead_jobs inserts require public.org_can_find_leads(org_id), so a free
-- workspace cannot queue work for the desktop by calling PostgREST directly.

-- Plans that include the lead finder. Base and up; free and the legacy
-- 'starter' do not. Outreach channels per plan are a site concern
-- (scout-web lib/plans.ts) because nothing in the database sends messages yet.
create or replace function public.org_can_find_leads(target uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  select exists (
    select 1 from public.organizations o
     where o.id = target
       and o.plan in ('base', 'pro', 'team', 'enterprise')
       and public.is_org_member(target)
  );
$$;

revoke all on function public.org_can_find_leads(uuid) from public;
grant execute on function public.org_can_find_leads(uuid) to authenticated;

-- ---------------------------------------------------------------------------

create table if not exists public.lead_briefs (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  -- The holylabs.net/sales analysis as it arrives: {business:{name, summary,
  -- offer}, segments:[{name, roles[], reason, signals[]}], website, lang}.
  -- jsonb rather than columns because the site renders it and the AI reads it;
  -- nothing queries inside it.
  brief jsonb not null,
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  constraint lead_briefs_size check (pg_column_size(brief) < 65536)
);

create table if not exists public.lead_chats (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  title text,
  network text check (network in ('linkedin', 'facebook', 'instagram')),
  -- [{role:'user'|'assistant', text, at, search?:{network, query}, jobId?}]
  turns jsonb not null default '[]'::jsonb,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint lead_chats_turns_size check (pg_column_size(turns) < 262144)
);

create index if not exists lead_chats_org_idx on public.lead_chats (org_id, updated_at desc);

create table if not exists public.lead_jobs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  chat_id uuid references public.lead_chats(id) on delete set null,
  network text not null check (network in ('linkedin', 'facebook', 'instagram')),
  query text not null check (char_length(query) between 1 and 200),
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  found integer not null default 0,
  error text,
  -- Which install ran it (a device label) and in which browser profile.
  runner text,
  profile_id text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);

-- The desktop's one query: this workspace's queued jobs, oldest first.
create index if not exists lead_jobs_queue_idx on public.lead_jobs (org_id, status, created_at);

create table if not exists public.leads (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  job_id uuid references public.lead_jobs(id) on delete set null,
  network text not null check (network in ('linkedin', 'facebook', 'instagram')),
  query text,
  name text,
  headline text,
  url text,
  profile_url text,
  body text check (char_length(body) <= 4000),
  photo text,
  status text not null default 'new' check (status in ('new', 'archived')),
  draft text check (char_length(draft) <= 2000),
  -- sha1 of the post url (or its text when there is no url), computed by the
  -- desktop runner. Unique per workspace: re-finding a post is a no-op.
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  constraint leads_dedupe unique (org_id, dedupe_key)
);

create index if not exists leads_org_status_idx on public.leads (org_id, status, created_at desc);
create index if not exists leads_job_idx on public.leads (job_id, created_at desc);

-- ---------------------------------------------------------------------------
-- RLS: org-wide, like profiles. Jobs add the plan check on insert.

alter table public.lead_briefs enable row level security;
alter table public.lead_chats enable row level security;
alter table public.lead_jobs enable row level security;
alter table public.leads enable row level security;

drop policy if exists "lead_briefs_all" on public.lead_briefs;
create policy "lead_briefs_all" on public.lead_briefs
  for all to authenticated
  using (public.is_org_member(org_id))
  with check (public.is_org_member(org_id));

drop policy if exists "lead_chats_all" on public.lead_chats;
create policy "lead_chats_all" on public.lead_chats
  for all to authenticated
  using (public.is_org_member(org_id))
  with check (public.is_org_member(org_id));

drop policy if exists "lead_jobs_select" on public.lead_jobs;
create policy "lead_jobs_select" on public.lead_jobs
  for select to authenticated
  using (public.is_org_member(org_id));

-- A new job is always 'queued' and only on a plan that includes the finder.
drop policy if exists "lead_jobs_insert" on public.lead_jobs;
create policy "lead_jobs_insert" on public.lead_jobs
  for insert to authenticated
  with check (status = 'queued' and found = 0 and public.org_can_find_leads(org_id));

-- The desktop app claims and closes jobs through its member session.
drop policy if exists "lead_jobs_update" on public.lead_jobs;
create policy "lead_jobs_update" on public.lead_jobs
  for update to authenticated
  using (public.is_org_member(org_id))
  with check (public.is_org_member(org_id));

drop policy if exists "lead_jobs_delete" on public.lead_jobs;
create policy "lead_jobs_delete" on public.lead_jobs
  for delete to authenticated
  using (public.is_org_member(org_id));

drop policy if exists "leads_all" on public.leads;
create policy "leads_all" on public.leads
  for all to authenticated
  using (public.is_org_member(org_id))
  with check (public.is_org_member(org_id));

-- Claiming is a compare-and-set the desktop calls, so two installs signed in to
-- the same workspace never run one job twice: only the call that moves it out
-- of 'queued' gets the row back.
create or replace function public.claim_lead_job(job uuid, runner_label text default null)
returns public.lead_jobs
language plpgsql
security invoker
set search_path to 'public', 'pg_temp'
as $$
declare
  claimed public.lead_jobs;
begin
  update public.lead_jobs
     set status = 'running', runner = left(runner_label, 120), started_at = now()
   where id = job and status = 'queued'
  returning * into claimed;
  return claimed; -- null when someone else got it first
end $$;

grant execute on function public.claim_lead_job(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Realtime: the desktop listens for new jobs, the site for job progress and
-- new leads. RLS applies to Realtime too, so each client hears its own org.

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'lead_jobs') then
    alter publication supabase_realtime add table public.lead_jobs;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'leads') then
    alter publication supabase_realtime add table public.leads;
  end if;
end $$;
