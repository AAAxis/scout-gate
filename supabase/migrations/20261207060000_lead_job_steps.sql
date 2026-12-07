-- Step-by-step screenshots of a lead search, so the website's chat can show
-- what the desktop app is doing in the browser profile while it searches.
--
--   lead_job_steps   one row per step (opened, search loaded, scroll n, read),
--                    with the screenshot's path in the lead-shots bucket.
--   lead-shots       private bucket, objects at <org_id>/<job_id>/<step>.jpg.
--
-- The desktop app (signed in as a member) uploads and inserts; members of the
-- workspace read. Realtime carries new steps to the open chat.

create table if not exists public.lead_job_steps (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  job_id uuid not null references public.lead_jobs(id) on delete cascade,
  step integer not null check (step between 0 and 100),
  label text not null check (char_length(label) between 1 and 200),
  shot_path text check (char_length(shot_path) <= 300),
  created_at timestamptz not null default now(),
  unique (job_id, step)
);

create index if not exists lead_job_steps_job_idx on public.lead_job_steps (job_id, step);

alter table public.lead_job_steps enable row level security;

drop policy if exists "lead_job_steps_select" on public.lead_job_steps;
create policy "lead_job_steps_select" on public.lead_job_steps
  for select to authenticated using (public.is_org_member(org_id));

-- Only for a job of the same workspace.
drop policy if exists "lead_job_steps_insert" on public.lead_job_steps;
create policy "lead_job_steps_insert" on public.lead_job_steps
  for insert to authenticated
  with check (
    public.is_org_member(org_id)
    and exists (select 1 from public.lead_jobs j where j.id = job_id and j.org_id = lead_job_steps.org_id)
  );

revoke update, delete on public.lead_job_steps from anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('lead-shots', 'lead-shots', false, 2097152, array['image/jpeg', 'image/png'])
on conflict (id) do nothing;

-- The first folder is the workspace id; a member may read and add its shots.
drop policy if exists "lead_shots_select" on storage.objects;
create policy "lead_shots_select" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'lead-shots'
    and (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
    and public.is_org_member(((storage.foldername(name))[1])::uuid)
  );

drop policy if exists "lead_shots_insert" on storage.objects;
create policy "lead_shots_insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'lead-shots'
    and (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
    and public.is_org_member(((storage.foldername(name))[1])::uuid)
  );

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'lead_job_steps') then
    alter publication supabase_realtime add table public.lead_job_steps;
  end if;
end $$;
