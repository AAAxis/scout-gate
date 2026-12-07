-- WhatsApp for lead outreach, through the self-hosted Evolution API bridge
-- (Baileys, linked-device protocol: the customer pairs their own phone by QR).
--
--   whatsapp_accounts  one row per workspace: the bridge instance it paired,
--                      the live state and the paired number.
--   whatsapp_messages  every message in and out, for the dashboard Inbox.
--
-- Members READ both. Nothing on the client writes them: scout-web's API routes
-- write with the service role after checking the session (pairing, sending)
-- or the webhook secret (messages and state from the bridge).

create table if not exists public.whatsapp_accounts (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  instance text not null unique,
  state text not null default 'close' check (state in ('connecting', 'open', 'close')),
  phone text,
  connected_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.whatsapp_messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  phone text not null,
  name text,
  direction text not null check (direction in ('in', 'out')),
  body text not null check (char_length(body) <= 8000),
  provider_id text,
  status text not null default 'sent' check (status in ('sent', 'failed', 'received')),
  created_by uuid,
  created_at timestamptz not null default now()
);

create index if not exists whatsapp_messages_org_idx on public.whatsapp_messages (org_id, created_at desc);
create index if not exists whatsapp_messages_thread_idx on public.whatsapp_messages (org_id, phone, created_at desc);
-- The bridge replays on reconnect; its message id is the stable identity.
-- Not partial (NULLs stay distinct), so ON CONFLICT (org_id, provider_id) can use it.
drop index if exists public.whatsapp_messages_once;
create unique index if not exists whatsapp_messages_once
  on public.whatsapp_messages (org_id, provider_id);

alter table public.whatsapp_accounts enable row level security;
alter table public.whatsapp_messages enable row level security;

drop policy if exists "whatsapp_accounts_select" on public.whatsapp_accounts;
create policy "whatsapp_accounts_select" on public.whatsapp_accounts
  for select to authenticated using (public.is_org_member(org_id));

drop policy if exists "whatsapp_messages_select" on public.whatsapp_messages;
create policy "whatsapp_messages_select" on public.whatsapp_messages
  for select to authenticated using (public.is_org_member(org_id));

revoke insert, update, delete on public.whatsapp_accounts from anon, authenticated;
revoke insert, update, delete on public.whatsapp_messages from anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'whatsapp_accounts') then
    alter publication supabase_realtime add table public.whatsapp_accounts;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'whatsapp_messages') then
    alter publication supabase_realtime add table public.whatsapp_messages;
  end if;
end $$;
