-- Developer's pages cost credits: 20 for a chat's first page, 10 for a change.
-- Keep in step with scout-web lib/plans.ts CREDIT_COSTS (page, pageChange).
--
-- Saving and charging happen together or not at all, so a page is never saved
-- for free and nobody pays for one that wasn't saved. One message is charged
-- once, however many versions Developer saves while answering it: p_ref is that
-- message's 'turn' row in assistant_actions. Answers, showing pages, publishing
-- and failed runs cost nothing.
--
-- Run before the site that calls it is deployed. The site before that keeps
-- working: it inserts into assistant_pages itself and charges nothing.

alter table public.credit_ledger drop constraint if exists credit_ledger_reason_check;
alter table public.credit_ledger add constraint credit_ledger_reason_check
  check (reason in ('grant', 'expire', 'pack', 'search', 'lead', 'draft', 'refund', 'admin', 'welcome', 'page'));

-- Returns {"id": uuid, "charged": credits taken by this call}. Raises NO_CREDITS
-- when the wallet can't pay, and 23505 when that version already exists.
create or replace function public.save_assistant_page(
  target uuid, p_chat uuid, p_user uuid, p_version integer, p_title text, p_html text, p_ref text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  first_page boolean;
  page_id uuid;
  charged integer := 0;
begin
  if p_ref is null or p_ref = '' then
    raise exception 'a page needs the message it was made for' using errcode = '22023';
  end if;
  if not exists (select 1 from public.lead_chats where id = p_chat and org_id = target) then
    raise exception 'no such chat in this workspace' using errcode = '42501';
  end if;

  first_page := not exists (select 1 from public.assistant_pages where chat_id = p_chat);
  insert into public.assistant_pages (org_id, chat_id, version, title, html, created_by)
  values (target, p_chat, p_version, p_title, p_html, p_user)
  returning id into page_id;

  if not exists (select 1 from public.credit_ledger where org_id = target and reason = 'page' and ref = p_ref) then
    charged := public._spend_credits(target, case when first_page then 20 else 10 end, 'page', p_ref, false);
    update public.credit_ledger set created_by = p_user where org_id = target and reason = 'page' and ref = p_ref;
  end if;
  return jsonb_build_object('id', page_id, 'charged', charged);
end $$;

-- The site's server only, after it checked membership and the daily limit.
revoke all on function public.save_assistant_page(uuid, uuid, uuid, integer, text, text, text) from public, anon, authenticated;
grant execute on function public.save_assistant_page(uuid, uuid, uuid, integer, text, text, text) to service_role;
