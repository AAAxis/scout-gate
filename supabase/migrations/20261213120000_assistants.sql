-- Assistants, step 1: Sales and Developer assistants on scoutweb.one.
--
-- An assistant is instructions plus a fixed set of tools. It is NOT an Agent
-- (a browser identity, public.browser_profiles / actor_prompts).
--
--   assistants         one per assistant a workspace made from a template
--   assistant_chats    conversations with it, turns kept as jsonb
--   assistant_pages    page drafts the Developer assistant saved, one row per
--                      version. Preview only: nothing here is published.
--   assistant_actions  the log: every turn and every tool call, refused ones too
--
-- Members can read their workspace's rows and write none of them. The site's
-- server writes with the service role after checking membership, the tool list
-- and the daily limit, so nobody can skip those checks, or edit the log, by
-- calling PostgREST directly.

create table if not exists public.assistants (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  template text not null check (template in ('sales', 'developer')),
  name text not null check (char_length(name) between 1 and 80),
  instructions text not null default '' check (char_length(instructions) <= 4000),
  -- Subset of the template's tools; the site refuses any other tool.
  tools text[] not null default '{}',
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index if not exists assistants_org_idx on public.assistants (org_id, created_at) where deleted_at is null;

create table if not exists public.assistant_chats (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  assistant_id uuid not null references public.assistants(id) on delete cascade,
  title text,
  -- [{role:'user'|'assistant', text, at, cards?:[{type:'page'|'draft'|'search', ...}]}]
  turns jsonb not null default '[]'::jsonb,
  -- Set while a turn runs, so two sends cannot overwrite each other.
  busy_until timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint assistant_chats_turns_size check (pg_column_size(turns) < 524288)
);

create index if not exists assistant_chats_org_idx on public.assistant_chats (org_id, updated_at desc);
create index if not exists assistant_chats_assistant_idx on public.assistant_chats (assistant_id);

create table if not exists public.assistant_pages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  chat_id uuid not null references public.assistant_chats(id) on delete cascade,
  version integer not null check (version > 0),
  title text not null check (char_length(title) between 1 and 120),
  html text not null check (octet_length(html) between 1 and 262144),
  created_at timestamptz not null default now(),
  unique (chat_id, version)
);

create index if not exists assistant_pages_org_idx on public.assistant_pages (org_id);

create table if not exists public.assistant_actions (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  assistant_id uuid references public.assistants(id) on delete set null,
  chat_id uuid references public.assistant_chats(id) on delete set null,
  user_id uuid,
  -- 'turn' for one message answered, otherwise the tool's name.
  action text not null check (char_length(action) between 1 and 60),
  status text not null check (status in ('started', 'ok', 'refused', 'failed')),
  detail text check (char_length(detail) <= 500),
  -- Model use, on 'turn' rows. For setting credit prices later.
  tokens_in integer,
  tokens_out integer,
  created_at timestamptz not null default now()
);

create index if not exists assistant_actions_org_idx on public.assistant_actions (org_id, action, created_at desc);
create index if not exists assistant_actions_assistant_idx on public.assistant_actions (assistant_id);
create index if not exists assistant_actions_chat_idx on public.assistant_actions (chat_id);

-- ---------------------------------------------------------------------------
-- Read for members, write for nobody but the service role (which bypasses RLS).

do $$
declare
  t text;
begin
  foreach t in array array['assistants', 'assistant_chats', 'assistant_pages', 'assistant_actions'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_org_member(org_id))', t || '_select', t);
  end loop;
end $$;
