-- Scout Web's Telegram chat agent: one global bot (scoutweb.one's own, with a
-- webhook at /api/telegram/webhook) that talks to the same chat agent as the
-- dashboard's chat window, as the Scout Web user a Telegram account is linked to.
--
-- Why not public.user_telegram? That table is the chat of each WORKSPACE's
-- notification bot (organizations.telegram_bot_token, linked by the desktop
-- launcher through getUpdates). A private chat id is the same for every bot,
-- but a bot can only message someone who started THAT bot, so a row written
-- by the global bot would make the workspace bot believe it can reach a member
-- it can't. Different bot, different consent: separate tables.
--
-- Everything here is re-runnable.

-- ---------------------------------------------------------------------------
-- telegram_agent_links: one Telegram account per Scout Web user and back
-- ---------------------------------------------------------------------------
--
-- Written only by the webhook (service role) once Telegram itself has proven
-- who is on the other end: a /start <code> deep link, or the Confirm button
-- the bot sends after the user pasted their Telegram id on the dashboard.
-- The workspace is NOT pinned here: each message runs in the user's current
-- workspace (public.active_org, else their first), exactly like the web chat.
create table if not exists public.telegram_agent_links (
  user_id           uuid primary key references auth.users (id) on delete cascade,
  telegram_user_id  bigint not null unique,
  chat_id           bigint not null,
  telegram_username text,
  -- The lead_chats row the Telegram conversation is writing to (/new starts
  -- another), and what it searches for. Both only steer the agent.
  lead_chat_id      uuid references public.lead_chats (id) on delete set null,
  purpose           text not null default 'leads',
  linked_at         timestamptz not null default now(),
  constraint telegram_agent_links_purpose_check check (purpose in ('leads', 'jobs', 'rent'))
);

alter table public.telegram_agent_links enable row level security;

revoke all on public.telegram_agent_links from anon, authenticated;
grant select, delete on public.telegram_agent_links to authenticated;
grant all on public.telegram_agent_links to service_role;

drop policy if exists "read own telegram agent link" on public.telegram_agent_links;
create policy "read own telegram agent link"
  on public.telegram_agent_links for select to authenticated
  using (user_id = auth.uid());

drop policy if exists "unlink own telegram agent" on public.telegram_agent_links;
create policy "unlink own telegram agent"
  on public.telegram_agent_links for delete to authenticated
  using (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- telegram_agent_link_codes: short-lived link requests
-- ---------------------------------------------------------------------------
--
-- kind 'deeplink': t.me/<bot>?start=<code>, consumed by whoever opens it.
-- kind 'paste':    the user typed a Telegram id; only that Telegram account's
--                  Confirm press consumes it (telegram_user_id must match).
-- Service role only: the site creates them for the signed-in user and the
-- webhook consumes them. Nobody reads a code back through PostgREST.
create table if not exists public.telegram_agent_link_codes (
  code             text primary key,
  user_id          uuid not null references auth.users (id) on delete cascade,
  kind             text not null,
  telegram_user_id bigint,
  created_at       timestamptz not null default now(),
  expires_at       timestamptz not null default now() + interval '10 minutes',
  constraint telegram_agent_link_codes_kind_check check (kind in ('deeplink', 'paste')),
  constraint telegram_agent_link_codes_paste_check check (kind <> 'paste' or telegram_user_id is not null)
);

create index if not exists telegram_agent_link_codes_user_idx on public.telegram_agent_link_codes (user_id);

alter table public.telegram_agent_link_codes enable row level security;

revoke all on public.telegram_agent_link_codes from anon, authenticated;
grant all on public.telegram_agent_link_codes to service_role;

-- ---------------------------------------------------------------------------
-- telegram_agent_updates: webhook de-duplication
-- ---------------------------------------------------------------------------
--
-- Telegram re-delivers an update it thinks failed; the webhook claims each
-- update_id here first so a retry never runs (and bills) a search twice.
create table if not exists public.telegram_agent_updates (
  update_id   bigint primary key,
  received_at timestamptz not null default now()
);

alter table public.telegram_agent_updates enable row level security;

revoke all on public.telegram_agent_updates from anon, authenticated;
grant all on public.telegram_agent_updates to service_role;
