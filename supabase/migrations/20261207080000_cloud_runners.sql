-- Cloud runners: the desktop app becomes optional.
--
-- A workspace's jobs (lead searches, automation runs) run on one of:
--   shared     a Scout-run Windows machine several workspaces share (default)
--   dedicated  a Scout-run Windows machine for this workspace alone
--   desktop    the Scout Web desktop app on the customer's own computer
--
-- On a cloud machine each workspace runs in a Windows user of its own, as a
-- copy of the Scout Web app signed in as that workspace's runner: an auth user
-- with role 'runner' in org_members. Every existing policy (is_org_member)
-- then lets it claim and close the workspace's jobs and nothing else; runners
-- take no seat and never appear in the team list.
--
--   runners             the machines (written by the website's service role)
--   runner_assignments  which machine and Windows user runs a workspace

alter table public.org_members drop constraint if exists org_members_role_check;
alter table public.org_members add constraint org_members_role_check
  check (role in ('owner', 'admin', 'member', 'runner'));

create or replace function public.enforce_seat_limit()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  lim  int;
  used int;
begin
  if new.role = 'runner' then
    return new;
  end if;

  select seat_limit into lim
    from public.organizations
   where id = new.org_id
     for no key update;

  if lim is null then
    return new;
  end if;

  select count(*) into used
    from public.org_members
   where org_id = new.org_id and role <> 'runner';

  if used >= lim then
    raise exception 'seat_limit_reached'
      using errcode = 'check_violation',
            hint = 'Upgrade the plan or buy an extra seat to add members.';
  end if;

  return new;
end $$;

alter table public.organizations
  add column if not exists runner_mode text not null default 'shared';
alter table public.organizations drop constraint if exists organizations_runner_mode_check;
alter table public.organizations add constraint organizations_runner_mode_check
  check (runner_mode in ('shared', 'dedicated', 'desktop'));

-- Workspaces whose desktop app checked in during the last 30 days keep running
-- there, so nothing moves under anyone's feet; everyone else starts in the cloud.
update public.organizations o
   set runner_mode = 'desktop'
 where exists (
   select 1 from public.desktop_devices d
    where d.org_id = o.id and d.last_seen_at > now() - interval '30 days'
 );

create table if not exists public.runners (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (char_length(name) between 1 and 60),
  kind text not null check (kind in ('shared', 'dedicated')),
  region text not null default 'swedencentral',
  -- Workspaces it may hold; a dedicated machine holds one.
  capacity integer not null default 6 check (capacity between 1 and 50),
  status text not null default 'provisioning' check (status in ('provisioning', 'online', 'offline', 'retired')),
  version text check (char_length(version) <= 40),
  last_seen_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.runner_assignments (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  runner_id uuid not null references public.runners(id) on delete restrict,
  -- The runner's auth user (role 'runner' in org_members).
  user_id uuid not null unique references auth.users(id) on delete cascade,
  windows_user text not null check (windows_user ~ '^sw[0-9a-f]{12}$'),
  -- Set by the machine once that workspace's app is up and signed in.
  state text not null default 'pending' check (state in ('pending', 'running', 'error')),
  error text check (char_length(error) <= 300),
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  unique (runner_id, windows_user)
);

create index if not exists runner_assignments_runner_idx on public.runner_assignments (runner_id);

alter table public.runners enable row level security;
alter table public.runner_assignments enable row level security;

-- Members see where their own workspace runs; machines are the service role's.
drop policy if exists "runner_assignments_select" on public.runner_assignments;
create policy "runner_assignments_select" on public.runner_assignments
  for select to authenticated using (public.is_org_member(org_id));

revoke insert, update, delete on public.runners from anon, authenticated;
revoke insert, update, delete on public.runner_assignments from anon, authenticated;
revoke select on public.runners from anon, authenticated;

-- "Should this install run the workspace's jobs?" The desktop app asks before
-- draining a queue: a runner always runs its own workspace; a person's app only
-- when the workspace chose the desktop.
create or replace function public.should_run_jobs(p_org uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  select case
    when m.role = 'runner' then true
    else o.runner_mode = 'desktop'
  end
  from public.org_members m
  join public.organizations o on o.id = m.org_id
  where m.org_id = p_org and m.user_id = auth.uid();
$$;

revoke all on function public.should_run_jobs(uuid) from public;
grant execute on function public.should_run_jobs(uuid) to authenticated;
