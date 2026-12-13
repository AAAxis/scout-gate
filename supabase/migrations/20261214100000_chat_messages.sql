-- Messages, the assistant in New chat on scoutweb.one that writes an email or
-- a WhatsApp to a person the user names.
--
--   assistant_messages   one row per message it prepared. The address is fixed
--                        when the draft is made, so what is sent goes where the
--                        card said. The words stay in the chat, not here.
--
-- Members can read their workspace's rows and write none. The site's server
-- writes them, and sends only after the person presses Approve & send.
--
-- Run before the site that uses it is deployed. The site before that keeps
-- working: nothing here changes what it uses.

-- The log takes any assistant's short name, so a new assistant no longer needs
-- a change here. Only the site's server can write the log, and the names are in
-- scout-web lib/assistants/templates.ts.
alter table public.assistant_actions drop constraint if exists assistant_actions_assistant_check;
alter table public.assistant_actions add constraint assistant_actions_assistant_check
  check (assistant ~ '^[a-z]{1,20}$');

create table if not exists public.assistant_messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  -- Kept when the chat is deleted: the daily limit counts these rows.
  chat_id uuid references public.lead_chats(id) on delete set null,
  channel text not null check (channel in ('email', 'whatsapp')),
  recipient text not null check (char_length(recipient) between 3 and 320),
  name text check (char_length(name) <= 120),
  -- sending: handed to Gmail or WhatsApp. It stays that way if no answer came
  -- back, and is never sent again, because it may have arrived.
  status text not null default 'draft' check (status in ('draft', 'sending', 'sent', 'failed')),
  created_by uuid,
  created_at timestamptz not null default now(),
  -- The last press of Approve & send.
  sent_by uuid,
  sent_at timestamptz
);

create index if not exists assistant_messages_org_idx on public.assistant_messages (org_id, sent_at desc);
create index if not exists assistant_messages_chat_idx on public.assistant_messages (chat_id);

alter table public.assistant_messages enable row level security;
revoke all on public.assistant_messages from anon, authenticated;
grant select on public.assistant_messages to authenticated;
grant all on public.assistant_messages to service_role;
drop policy if exists assistant_messages_select on public.assistant_messages;
create policy assistant_messages_select on public.assistant_messages for select to authenticated using (public.is_org_member(org_id));

-- ---------------------------------------------------------------------------
-- Takes a draft for sending. Two presses at the same moment, or several drafts
-- at the daily limit, cannot both get through: the workspace's presses wait
-- for each other here.
--
-- Returns 'claimed' (send it now), 'sent' or 'sending' (don't), 'limit', or
-- 'missing'. A message that failed can be taken again.
create or replace function public.claim_assistant_message(target uuid, p_id uuid, p_user uuid, p_limit integer)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  state text;
begin
  perform pg_advisory_xact_lock(hashtextextended('assistant_messages:' || target::text, 0));
  select status into state from public.assistant_messages where id = p_id and org_id = target;
  if state is null then return 'missing'; end if;
  if state in ('sent', 'sending') then return state; end if;
  if (select count(*) from public.assistant_messages
      where org_id = target and status in ('sent', 'sending') and sent_at > now() - interval '24 hours') >= p_limit then
    return 'limit';
  end if;
  update public.assistant_messages set status = 'sending', sent_by = p_user, sent_at = now() where id = p_id;
  return 'claimed';
end $$;

-- The site's server only, after it checked membership.
revoke all on function public.claim_assistant_message(uuid, uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_assistant_message(uuid, uuid, uuid, integer) to service_role;
