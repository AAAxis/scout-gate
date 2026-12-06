-- Credits: each plan grants a monthly allowance; lead-finder work spends it.
--
--   credit_wallets  one row per workspace: `monthly` (the plan's allowance,
--                   reset on every paid invoice, leftovers expire) and `extra`
--                   (bought packs, never expire). Spending takes monthly first.
--   credit_ledger   every change, signed. Grants, packs and refunds carry a
--                   unique (reason, ref) so a replayed webhook is a no-op.
--
-- Costs (keep in step with scout-web lib/plans.ts CREDIT_COSTS):
--   search 10 · lead found 1 · AI-drafted message 2
--
-- Members can READ their wallet and ledger. Nothing on the client writes them:
-- spending happens in triggers (searches, leads) and in spend_credits (drafts),
-- granting only through service-role functions called by the billing webhook.

create table if not exists public.credit_wallets (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  monthly integer not null default 0 check (monthly >= 0),
  monthly_grant integer not null default 0 check (monthly_grant >= 0),
  extra integer not null default 0 check (extra >= 0),
  period_end timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.credit_ledger (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  delta integer not null,
  bucket text not null check (bucket in ('monthly', 'extra', 'mixed')),
  reason text not null check (reason in ('grant', 'expire', 'pack', 'search', 'lead', 'draft', 'refund', 'admin')),
  ref text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);

create index if not exists credit_ledger_org_idx on public.credit_ledger (org_id, created_at desc);
-- Idempotency for anything money or a webhook drives.
create unique index if not exists credit_ledger_once
  on public.credit_ledger (reason, ref)
  where reason in ('grant', 'pack', 'refund') and ref is not null;

alter table public.credit_wallets enable row level security;
alter table public.credit_ledger enable row level security;

drop policy if exists "credit_wallets_select" on public.credit_wallets;
create policy "credit_wallets_select" on public.credit_wallets
  for select to authenticated using (public.is_org_member(org_id));

drop policy if exists "credit_ledger_select" on public.credit_ledger;
create policy "credit_ledger_select" on public.credit_ledger
  for select to authenticated using (public.is_org_member(org_id));

-- ---------------------------------------------------------------------------

-- The monthly allowance for a plan. Legacy keys map to their nearest plan.
create or replace function public.plan_monthly_credits(p_plan text)
returns integer
language sql
immutable
as $$
  select case p_plan
    when 'base' then 1000
    when 'pro' then 3000
    when 'team' then 10000
    when 'enterprise' then 10000
    else 0
  end;
$$;

-- Take `amount` from a wallet, monthly bucket first. With allow_partial the
-- spend is clamped to what is there (a lead the desktop already found is never
-- rejected); without it, too little raises NO_CREDITS and nothing is taken.
-- Internal: not callable by clients.
create or replace function public._spend_credits(target uuid, amount integer, p_reason text, p_ref text, allow_partial boolean)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  w public.credit_wallets;
  take_m integer;
  take_x integer;
  total integer;
begin
  if amount <= 0 then return 0; end if;
  insert into public.credit_wallets (org_id) values (target) on conflict do nothing;
  select * into w from public.credit_wallets where org_id = target for update;

  if w.monthly + w.extra < amount and not allow_partial then
    raise exception 'NO_CREDITS' using errcode = 'P0001',
      hint = format('Needs %s credits, %s left.', amount, w.monthly + w.extra);
  end if;

  take_m := least(w.monthly, amount);
  take_x := least(w.extra, amount - take_m);
  total := take_m + take_x;
  if total = 0 then return 0; end if;

  update public.credit_wallets
     set monthly = monthly - take_m, extra = extra - take_x, updated_at = now()
   where org_id = target;
  insert into public.credit_ledger (org_id, delta, bucket, reason, ref)
  values (target, -total, case when take_x = 0 then 'monthly' when take_m = 0 then 'extra' else 'mixed' end, p_reason, p_ref);
  return total;
end $$;

revoke all on function public._spend_credits(uuid, integer, text, text, boolean) from public, anon, authenticated;

-- Client-callable spend for work the site does itself (AI drafts). The cost is
-- fixed here, not passed in, so a caller can only spend its own workspace's
-- credits at the published price.
create or replace function public.spend_credits(target uuid, p_reason text, p_ref text default null)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if not public.is_org_member(target) then
    raise exception 'not a member' using errcode = '42501';
  end if;
  if p_reason = 'draft' then
    return public._spend_credits(target, 2, 'draft', left(p_ref, 120), false);
  end if;
  raise exception 'unknown reason %', p_reason using errcode = '22023';
end $$;

revoke all on function public.spend_credits(uuid, text, text) from public, anon;
grant execute on function public.spend_credits(uuid, text, text) to authenticated;

-- Start a new monthly period: leftovers of the old allowance expire, the new
-- allowance lands. `p_ref` (the invoice id) makes a replay a no-op: returns
-- false when this period was already granted. Service role only.
create or replace function public.grant_monthly_credits(target uuid, amount integer, p_ref text, p_period_end timestamptz default null)
returns boolean
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  w public.credit_wallets;
begin
  if exists (select 1 from public.credit_ledger where reason = 'grant' and ref = p_ref) then
    return false;
  end if;
  insert into public.credit_wallets (org_id) values (target) on conflict do nothing;
  select * into w from public.credit_wallets where org_id = target for update;
  if w.monthly > 0 then
    insert into public.credit_ledger (org_id, delta, bucket, reason, ref, created_by)
    values (target, -w.monthly, 'monthly', 'expire', p_ref, null);
  end if;
  update public.credit_wallets
     set monthly = greatest(amount, 0), monthly_grant = greatest(amount, 0),
         period_end = p_period_end, updated_at = now()
   where org_id = target;
  insert into public.credit_ledger (org_id, delta, bucket, reason, ref, created_by)
  values (target, greatest(amount, 0), 'monthly', 'grant', p_ref, null);
  return true;
end $$;

revoke all on function public.grant_monthly_credits(uuid, integer, text, timestamptz) from public, anon, authenticated;
grant execute on function public.grant_monthly_credits(uuid, integer, text, timestamptz) to service_role;

-- A bought pack. `p_ref` is the checkout session id. Service role only.
create or replace function public.add_pack_credits(target uuid, amount integer, p_ref text)
returns boolean
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if amount <= 0 then return false; end if;
  if exists (select 1 from public.credit_ledger where reason = 'pack' and ref = p_ref) then
    return false;
  end if;
  insert into public.credit_wallets (org_id) values (target) on conflict do nothing;
  update public.credit_wallets set extra = extra + amount, updated_at = now() where org_id = target;
  insert into public.credit_ledger (org_id, delta, bucket, reason, ref, created_by)
  values (target, amount, 'extra', 'pack', p_ref, null);
  return true;
end $$;

revoke all on function public.add_pack_credits(uuid, integer, text) from public, anon, authenticated;
grant execute on function public.add_pack_credits(uuid, integer, text) to service_role;

-- ---------------------------------------------------------------------------
-- Spending hooks on the lead finder.

-- A search costs 10 up front; with too few credits the insert fails NO_CREDITS.
create or replace function public.lead_jobs_charge()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  perform public._spend_credits(new.org_id, 10, 'search', new.id::text, false);
  return new;
end $$;

drop trigger if exists lead_jobs_charge on public.lead_jobs;
create trigger lead_jobs_charge before insert on public.lead_jobs
  for each row execute function public.lead_jobs_charge();

-- A search that failed without finding anything gives its 10 back, once.
create or replace function public.lead_jobs_refund()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if new.status = 'failed' and old.status is distinct from 'failed' and new.found = 0
     and exists (select 1 from public.credit_ledger where reason = 'search' and ref = new.id::text)
     and not exists (select 1 from public.credit_ledger where reason = 'refund' and ref = new.id::text) then
    insert into public.credit_wallets (org_id) values (new.org_id) on conflict do nothing;
    update public.credit_wallets set monthly = monthly + 10, updated_at = now() where org_id = new.org_id;
    insert into public.credit_ledger (org_id, delta, bucket, reason, ref, created_by)
    values (new.org_id, 10, 'monthly', 'refund', new.id::text, null);
  end if;
  return new;
end $$;

drop trigger if exists lead_jobs_refund on public.lead_jobs;
create trigger lead_jobs_refund after update of status on public.lead_jobs
  for each row execute function public.lead_jobs_refund();

-- Each lead found costs 1, clamped: the desktop's insert never fails on credits.
create or replace function public.leads_charge()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  perform public._spend_credits(new.org_id, 1, 'lead', new.id::text, true);
  return new;
end $$;

drop trigger if exists leads_charge on public.leads;
create trigger leads_charge after insert on public.leads
  for each row execute function public.leads_charge();

revoke all on function public.lead_jobs_charge() from public, anon, authenticated;
revoke all on function public.lead_jobs_refund() from public, anon, authenticated;
revoke all on function public.leads_charge() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Launch: every workspace gets a wallet; paid ones get this month's allowance.

insert into public.credit_wallets (org_id)
select id from public.organizations
on conflict do nothing;

select public.grant_monthly_credits(o.id, public.plan_monthly_credits(o.plan), 'launch:' || o.id::text, null)
  from public.organizations o
 where public.plan_monthly_credits(o.plan) > 0;

-- Realtime: the dashboard's credits meter follows the wallet.
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'credit_wallets') then
    alter publication supabase_realtime add table public.credit_wallets;
  end if;
end $$;
