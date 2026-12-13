-- Skills people add to the chat on scoutweb.one, from a GitHub or skills.sh link.
--
-- The site downloads a skill, checks it and saves exactly what it read here as
-- 'checked'. The owner's Install button turns that saved copy on. What runs is
-- therefore what was checked and shown, even if the repository changes later;
-- commit_sha says which version it was.
--
-- Only text is kept. Programs in a skill are listed by name and never stored
-- or run, and the files of a skill that was refused are not stored either.
--
-- Members read their workspace's rows and write none. The site's server writes
-- with the service role after its checks (scout-web lib/skills).

create table if not exists public.workspace_skills (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (name ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  description text not null check (char_length(description) <= 1024),
  -- What the check says it does, in plain words.
  summary text not null check (char_length(summary) <= 500),
  license text check (char_length(license) <= 100),
  source text not null check (source like 'https://github.com/%' and char_length(source) <= 1000),
  commit_sha text not null check (commit_sha ~ '^[0-9a-f]{40}$'),
  -- [{"path": "SKILL.md", "text": "…"}, …]
  files jsonb not null default '[]'::jsonb check (jsonb_typeof(files) = 'array' and octet_length(files::text) <= 1048576),
  scripts text[] not null default '{}',
  -- 'not_yet': fine, but it mostly needs to run programs.
  verdict text not null check (verdict in ('ready', 'not_yet', 'blocked')),
  needs text[] not null default '{}',
  warnings text[] not null default '{}',
  status text not null default 'checked' check (status in ('checked', 'installed', 'removed')),
  created_by uuid,
  created_at timestamptz not null default now(),
  changed_at timestamptz not null default now(),
  check (status <> 'installed' or verdict = 'ready')
);

create unique index if not exists workspace_skills_installed_idx on public.workspace_skills (org_id, name) where status = 'installed';
create index if not exists workspace_skills_org_idx on public.workspace_skills (org_id, created_at desc);

alter table public.workspace_skills enable row level security;
revoke all on public.workspace_skills from anon, authenticated;
grant select on public.workspace_skills to authenticated;
grant all on public.workspace_skills to service_role;
drop policy if exists workspace_skills_select on public.workspace_skills;
create policy workspace_skills_select on public.workspace_skills for select to authenticated using (public.is_org_member(org_id));

-- Turns a checked skill on and an older one of the same name off, together.
-- Returns its name. Pressing Install twice is fine.
create or replace function public.install_workspace_skill(target uuid, p_id uuid, p_max integer)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  s public.workspace_skills;
begin
  -- One at a time per workspace, so two installs can't pass the limit together.
  perform 1 from public.organizations where id = target for update;
  select * into s from public.workspace_skills where id = p_id and org_id = target;
  if s.id is null or s.verdict <> 'ready' or s.status = 'removed' then
    raise exception 'SKILL_NOT_READY' using errcode = 'P0001';
  end if;
  if s.status = 'installed' then
    return s.name;
  end if;
  update public.workspace_skills set status = 'removed', files = '[]'::jsonb, changed_at = now()
    where org_id = target and name = s.name and status = 'installed';
  if (select count(*) from public.workspace_skills where org_id = target and status = 'installed') >= p_max then
    raise exception 'TOO_MANY_SKILLS' using errcode = 'P0001';
  end if;
  update public.workspace_skills set status = 'installed', changed_at = now() where id = p_id;
  return s.name;
end $$;

-- The site's server only, after it checked that the person owns the workspace.
revoke all on function public.install_workspace_skill(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.install_workspace_skill(uuid, uuid, integer) to service_role;

-- Every check, install, removal and use goes into the same log as Sales, Developer and pictures.
alter table public.assistant_actions drop constraint if exists assistant_actions_assistant_check;
alter table public.assistant_actions add constraint assistant_actions_assistant_check
  check (assistant in ('sales', 'developer', 'image', 'skills'));
