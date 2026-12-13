-- Chat list on scoutweb.one: each person's own order, and only the person who
-- started a chat can delete it.
--
-- Run before the site that uses it is deployed. The site before that keeps
-- working: it never deletes chats and doesn't read the new table.

create table if not exists public.lead_chat_orders (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  chat_ids uuid[] not null default '{}' check (cardinality(chat_ids) <= 500),
  updated_at timestamptz not null default now(),
  primary key (user_id, org_id)
);
create index if not exists lead_chat_orders_org_idx on public.lead_chat_orders (org_id);

alter table public.lead_chat_orders enable row level security;
revoke all on public.lead_chat_orders from anon, authenticated;
grant select, insert, update on public.lead_chat_orders to authenticated;
grant all on public.lead_chat_orders to service_role;
drop policy if exists lead_chat_orders_own on public.lead_chat_orders;
create policy lead_chat_orders_own on public.lead_chat_orders for all to authenticated
  using (user_id = (select auth.uid()) and public.is_org_member(org_id))
  with check (user_id = (select auth.uid()) and public.is_org_member(org_id));

-- On top of lead_chats_all, which lets every member read and write every chat.
drop policy if exists lead_chats_delete_own on public.lead_chats;
create policy lead_chats_delete_own on public.lead_chats as restrictive for delete to authenticated
  using (created_by = (select auth.uid()));

-- Who started a chat can't be rewritten, or the rule above could be walked around.
create or replace function public.keep_lead_chat_creator() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.created_by := old.created_by;
  return new;
end $$;
drop trigger if exists lead_chats_keep_creator on public.lead_chats;
create trigger lead_chats_keep_creator before update on public.lead_chats
  for each row execute function public.keep_lead_chat_creator();
