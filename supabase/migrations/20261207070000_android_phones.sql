-- Cloud Android phones (Redroid containers on Scout Web phone hosts).
--
-- scoutweb.one's server creates and deletes them on a host's agent and writes
-- this table with the service role; members of the workspace read it. ADB is
-- reached only through the host's authenticated WebSocket tunnel, opened with
-- a short-lived ticket the server signs (app/api/phones/[id]/ticket).

create table if not exists public.android_phones (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  android text not null default '13' check (android in ('11', '12', '13')),
  host text not null check (char_length(host) <= 200),
  status text not null default 'creating' check (status in ('creating', 'running', 'error')),
  error text,
  created_by uuid,
  created_at timestamptz not null default now()
);

create index if not exists android_phones_org_idx on public.android_phones (org_id, created_at);

alter table public.android_phones enable row level security;

drop policy if exists "android_phones_select" on public.android_phones;
create policy "android_phones_select" on public.android_phones
  for select to authenticated using (public.is_org_member(org_id));

revoke insert, update, delete on public.android_phones from anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'android_phones') then
    alter publication supabase_realtime add table public.android_phones;
  end if;
end $$;
