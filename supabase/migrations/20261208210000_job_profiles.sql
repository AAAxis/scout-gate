-- A person's own job search: what they're looking for, their CV and their
-- cover letter. Per USER, not per workspace: it is theirs, and it follows them
-- across workspaces. Shown in the dashboard's Jobs mode.
--
--   job_profiles   one row per user: preferences (jsonb), cover letter text,
--                  and the paths of the CV / cover letter files.
--   job-docs       private bucket, objects at <user_id>/<cv|cover>/<file>.
--
-- Only the owner reads or writes either, straight from the browser under RLS.

create table if not exists public.job_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  prefs jsonb not null default '{}'::jsonb check (jsonb_typeof(prefs) = 'object' and pg_column_size(prefs) <= 16384),
  cover_letter text check (char_length(cover_letter) <= 8000),
  cv_path text check (char_length(cv_path) <= 400),
  cv_name text check (char_length(cv_name) <= 255),
  cv_size bigint check (cv_size >= 0),
  cover_path text check (char_length(cover_path) <= 400),
  cover_name text check (char_length(cover_name) <= 255),
  updated_at timestamptz not null default now()
);

comment on column public.job_profiles.prefs is
  '{roles: text[], locations: text[], remote: "any"|"remote"|"hybrid"|"onsite", salary_min, salary_currency, salary_period, employment: text[], seniority, languages: text[], skills: text[], notes}';

alter table public.job_profiles enable row level security;

drop policy if exists "job_profiles_own" on public.job_profiles;
create policy "job_profiles_own" on public.job_profiles
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

revoke all on public.job_profiles from anon;

-- 5 MB, documents only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('job-docs', 'job-docs', false, 5242880, array[
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/rtf',
  'text/plain'
])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- The first folder is the owner's user id.
drop policy if exists "job_docs_own" on storage.objects;
create policy "job_docs_own" on storage.objects
  for all to authenticated
  using (bucket_id = 'job-docs' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'job-docs' and (storage.foldername(name))[1] = auth.uid()::text);
