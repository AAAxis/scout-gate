-- Sales and Developer, the assistants inside New chat on scoutweb.one (step 1).
--
-- The chat hands a message to one of them. They are not Agents, which are
-- browser identities (public.browser_profiles / actor_prompts), and nobody
-- creates or sets them up: who they are and what tools they have is site code
-- (scout-web lib/assistants). Conversations stay in lead_chats. Two tables:
--
--   assistant_pages    page drafts Developer saved, one row per version.
--                      Preview only: nothing here is published.
--   assistant_actions  the log: every message handed over and every tool call,
--                      refused ones too
--
-- Members can read their workspace's rows and write none of them. The site's
-- server writes with the service role after checking membership, the tool list
-- and the daily limit, so nobody can skip those checks, or edit the log, by
-- calling PostgREST directly.

create table if not exists public.assistant_pages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  chat_id uuid not null references public.lead_chats(id) on delete cascade,
  version integer not null check (version > 0),
  title text not null check (char_length(title) between 1 and 120),
  html text not null check (octet_length(html) between 1 and 262144),
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (chat_id, version)
);

create index if not exists assistant_pages_org_idx on public.assistant_pages (org_id, created_at desc);

create table if not exists public.assistant_actions (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  chat_id uuid references public.lead_chats(id) on delete set null,
  user_id uuid,
  assistant text not null check (assistant in ('sales', 'developer')),
  -- 'turn' for one message handed over, otherwise the tool's name.
  action text not null check (char_length(action) between 1 and 60),
  status text not null check (status in ('started', 'ok', 'refused', 'failed')),
  detail text check (char_length(detail) <= 500),
  -- Model use, on 'turn' rows. For setting credit prices later.
  tokens_in integer,
  tokens_out integer,
  created_at timestamptz not null default now()
);

create index if not exists assistant_actions_org_idx on public.assistant_actions (org_id, action, created_at desc);
create index if not exists assistant_actions_chat_idx on public.assistant_actions (chat_id);

-- ---------------------------------------------------------------------------
-- Read for members, write for nobody but the service role (which bypasses RLS).

do $$
declare
  t text;
begin
  foreach t in array array['assistant_pages', 'assistant_actions'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_org_member(org_id))', t || '_select', t);
  end loop;
end $$;
