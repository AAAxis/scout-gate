-- Pricing, December 2026: $0 / $20 / $100 / $200, Enterprise retired.
--
-- The plan KEYS do not change (organizations_plan_check, subscriptions and every
-- shipped desktop build know free/base/pro/team). What changes is what each key
-- is sold as and what it grants:
--
--   key    label     price   profiles  seats  automations  credits/month
--   free   Free         $0         5      1          2       0  (+ $5 welcome credit, once)
--   base   Starter     $20        50      1         10    1000
--   pro    Team       $100       300     10         10    5000
--   team   Business   $200      1000     25        100   12000
--
-- Enterprise was the marketing label of `team`; those workspaces are now the
-- Business tier, keep the key, and keep 1000 profiles / 25 seats. Nothing to
-- move. Existing subscribers keep their Stripe price; their limits and monthly
-- credits follow the table above from their next paid invoice, which is when
-- the billing webhook re-applies the plan.
--
-- Keep in step with scout-web lib/plans.ts (PLANS, WELCOME_CREDITS,
-- canFindLeads) and the desktop's src/plans.ts.

-- ---------------------------------------------------------------------------
-- Limits per plan.

create or replace function public.apply_plan_entitlements(p_org uuid, p_plan text)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  p_profiles    int;
  p_seats       int;
  p_automations int;
begin
  case lower(trim(p_plan))
    when 'free'       then p_profiles :=    5; p_seats :=  1; p_automations :=   2;
    when 'starter'    then p_profiles :=   50; p_seats :=  1; p_automations :=  10; -- legacy key, as base
    when 'base'       then p_profiles :=   50; p_seats :=  1; p_automations :=  10;
    when 'pro'        then p_profiles :=  300; p_seats := 10; p_automations :=  10;
    when 'team'       then p_profiles := 1000; p_seats := 25; p_automations := 100;
    when 'enterprise' then p_profiles := 1000; p_seats := 25; p_automations := 100; -- legacy key, as team
    else
      raise exception 'unknown_plan: %', p_plan using errcode = 'check_violation';
  end case;

  update public.organizations
     set profile_limit    = p_profiles,
         seat_limit       = p_seats,
         automation_limit = p_automations
   where id = p_org;

  if not found then
    raise exception 'organization_not_found' using errcode = 'check_violation';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Monthly credits per plan.

create or replace function public.plan_monthly_credits(p_plan text)
returns integer
language sql
immutable
as $$
  select case p_plan
    when 'base' then 1000
    when 'pro' then 5000
    when 'team' then 12000
    when 'enterprise' then 12000
    else 0
  end;
$$;

-- ---------------------------------------------------------------------------
-- The lead finder is on every plan now: searches spend credits, and Free starts
-- with the welcome credit. Membership is still required. Outreach channels stay
-- a site concern (scout-web LEAD_CHANNELS): Free has none.

create or replace function public.org_can_find_leads(target uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  select exists (
    select 1 from public.organizations o
     where o.id = target
       and public.is_org_member(target)
  );
$$;

-- ---------------------------------------------------------------------------
-- Welcome credit: $5 = 500 credits, once per PERSON, into `extra` (never
-- expires, survives an upgrade). Keyed on the owner's user id rather than the
-- workspace, so creating extra workspaces does not mint more free credit.

alter table public.credit_ledger drop constraint if exists credit_ledger_reason_check;
alter table public.credit_ledger add constraint credit_ledger_reason_check
  check (reason in ('grant', 'expire', 'pack', 'search', 'lead', 'draft', 'refund', 'admin', 'welcome'));

drop index if exists public.credit_ledger_once;
create unique index credit_ledger_once
  on public.credit_ledger (reason, ref)
  where reason in ('grant', 'pack', 'refund', 'welcome') and ref is not null;

-- Returns false when this person already had theirs. Service role / triggers only.
create or replace function public.grant_welcome_credits(target uuid, p_user uuid)
returns boolean
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  amount constant integer := 500; -- scout-web WELCOME_CREDITS
  v_ref text := 'welcome:' || p_user::text;
begin
  if target is null or p_user is null then return false; end if;
  if exists (select 1 from public.credit_ledger where reason = 'welcome' and ref = v_ref) then
    return false;
  end if;
  insert into public.credit_wallets (org_id) values (target) on conflict do nothing;
  update public.credit_wallets set extra = extra + amount, updated_at = now() where org_id = target;
  insert into public.credit_ledger (org_id, delta, bucket, reason, ref, created_by)
  values (target, amount, 'extra', 'welcome', v_ref, null);
  return true;
end $$;

revoke all on function public.grant_welcome_credits(uuid, uuid) from public, anon, authenticated;
grant execute on function public.grant_welcome_credits(uuid, uuid) to service_role;

-- Every way a workspace is born (bootstrap_org, create_workspace) inserts its
-- owner into org_members, so that is where the grant hangs.
create or replace function public.org_members_welcome_credits()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if new.role = 'owner' then
    perform public.grant_welcome_credits(new.org_id, new.user_id);
  end if;
  return new;
end $$;

revoke all on function public.org_members_welcome_credits() from public, anon, authenticated;

drop trigger if exists org_members_welcome_credits on public.org_members;
create trigger org_members_welcome_credits after insert on public.org_members
  for each row execute function public.org_members_welcome_credits();

-- Backfill: every owner of a free workspace today gets theirs once, into their
-- oldest free workspace. Paid owners get it too if they also own a free one;
-- an owner of paid workspaces only already has monthly credits.
do $$
declare
  r record;
begin
  for r in
    select distinct on (m.user_id) m.user_id, m.org_id
      from public.org_members m
      join public.organizations o on o.id = m.org_id
     where m.role = 'owner' and o.plan = 'free'
     order by m.user_id, o.created_at
  loop
    perform public.grant_welcome_credits(r.org_id, r.user_id);
  end loop;
end $$;
