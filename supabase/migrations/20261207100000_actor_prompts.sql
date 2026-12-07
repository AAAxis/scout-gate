-- Actors (browser profiles, renamed on the website) each get a prompt: how
-- that actor writes. The website applies it when drafting a first message to
-- a lead the actor found. Its own table, so the desktop app's profile sync
-- (which upserts browser_profiles rows) can never overwrite it.

create table if not exists public.actor_prompts (
  org_id uuid not null references public.organizations(id) on delete cascade,
  profile_id text not null check (char_length(profile_id) between 1 and 100),
  prompt text not null check (char_length(prompt) between 1 and 4000),
  updated_by uuid default auth.uid() references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (org_id, profile_id)
);

alter table public.actor_prompts enable row level security;

drop policy if exists "actor_prompts_all" on public.actor_prompts;
create policy "actor_prompts_all" on public.actor_prompts
  for all to authenticated
  using (public.is_org_member(org_id))
  with check (public.is_org_member(org_id));
