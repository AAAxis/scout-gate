-- The role of an agent (browser profile) on scoutweb.one: which of the chat's
-- assistants answers when that agent is picked. Set in the site's Agents tab,
-- where it takes the place of the prompt.
--
-- Its own table and not a column of actor_prompts: the desktop app deletes that
-- row when its prompt is empty, and the role would go with it.
--
-- Run before the site that uses it is deployed.

create table if not exists public.actor_roles (
  org_id uuid not null references public.organizations(id) on delete cascade,
  profile_id text not null check (char_length(profile_id) between 1 and 100),
  role text not null check (role in ('sales', 'developer', 'app', 'image', 'video', 'messages')),
  updated_by uuid default auth.uid() references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (org_id, profile_id)
);

alter table public.actor_roles enable row level security;
revoke all on public.actor_roles from anon, authenticated;
grant select, insert, update, delete on public.actor_roles to authenticated;
grant all on public.actor_roles to service_role;

drop policy if exists "actor_roles_all" on public.actor_roles;
create policy "actor_roles_all" on public.actor_roles
  for all to authenticated
  using (public.is_org_member(org_id))
  with check (public.is_org_member(org_id));
