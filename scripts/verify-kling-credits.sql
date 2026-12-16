-- Run against an empty local PostgreSQL database.
\set ON_ERROR_STOP on
begin;
create role anon;
create role authenticated;
create role service_role;
create schema auth;
create table auth.users(id uuid primary key);
create table public.organizations(id uuid primary key);
create table public.org_members(org_id uuid,user_id uuid,role text);
create table public.credit_wallets(org_id uuid primary key,monthly integer,extra integer,period_end timestamptz,updated_at timestamptz default now());
create table public.credit_ledger(org_id uuid,delta integer,bucket text,reason text,ref text,created_by uuid);
create function public._spend_credits(target uuid, amount integer, p_reason text, p_ref text, allow_partial boolean)
returns integer language plpgsql as $$
declare w public.credit_wallets;
begin
  select * into w from public.credit_wallets where org_id=target for update;
  if w.monthly+w.extra<amount then raise exception 'NO_CREDITS'; end if;
  update public.credit_wallets set monthly=greatest(0,monthly-amount),extra=extra-greatest(0,amount-monthly) where org_id=target;
  insert into public.credit_ledger(org_id,delta,bucket,reason,ref) values(target,-amount,'mixed',p_reason,p_ref);
  return amount;
end $$;
\ir ../supabase/migrations/20261216152245_kling_video_jobs.sql
do $$
declare
  org constant uuid := '00000000-0000-0000-0000-000000000001';
  owner_id constant uuid := '00000000-0000-0000-0000-000000000002';
  other_id constant uuid := '00000000-0000-0000-0000-000000000003';
  job constant uuid := '00000000-0000-0000-0000-000000000004';
  other_job constant uuid := '00000000-0000-0000-0000-000000000005';
begin
  insert into public.organizations values (org);
  insert into auth.users values (owner_id),(other_id);
  insert into public.org_members values(org,owner_id,'owner');
  insert into public.credit_wallets(org_id,monthly,extra,period_end) values(org,25,75,now()+interval '1 week');
  if has_function_privilege('authenticated','public.reserve_scout_kling_video(uuid,uuid,uuid,text,text)','execute') then
    raise exception 'Browser can call service RPC';
  end if;
  begin
    perform public.reserve_scout_kling_video(org,other_id,job,'Test','16:9');
    raise exception 'Outsider obtained a reservation';
  exception when insufficient_privilege then null;
  end;
  if public.reserve_scout_kling_video(org,owner_id,job,'Test','16:9')->>'created' <> 'true' then
    raise exception 'First request did not reserve';
  end if;
  if public.reserve_scout_kling_video(org,owner_id,job,'Test','16:9')->>'created' <> 'false' then
    raise exception 'Replay was not idempotent';
  end if;
  if (select monthly+extra from public.credit_wallets where org_id=org) <> 10 then raise exception 'Wrong debit'; end if;
  begin
    perform public.reserve_scout_kling_video(org,owner_id,other_job,'Denied','1:1');
    raise exception 'Concurrent generation was allowed' using errcode = '23000';
  exception when raise_exception then
    if sqlerrm <> 'VIDEO_ALREADY_RUNNING' then raise; end if;
  end;
  perform public.finish_scout_kling_video(job,'failed','KLING_PROVIDER');
  perform public.finish_scout_kling_video(job,'failed','KLING_PROVIDER');
  if (select row(monthly,extra) from public.credit_wallets where org_id=org) is distinct from row(25,75) then raise exception 'Wrong refund'; end if;
  delete from public.scout_kling_videos where id=job;
  begin
    perform public.reserve_scout_kling_video(org,owner_id,job,'Replay','16:9');
    raise exception 'Expired request ID was recharged' using errcode = '23000';
  exception when raise_exception then
    if sqlerrm <> 'EXPIRED_REQUEST' then raise; end if;
  end;
  perform public.reserve_scout_kling_video(org,owner_id,other_job,'Test','1:1');
  update public.scout_kling_videos set state='copying' where id=other_job;
  perform public.finish_scout_kling_video(other_job,'done');
  perform public.finish_scout_kling_video(other_job,'failed','KLING_PROVIDER');
  if (select monthly+extra from public.credit_wallets where org_id=org) <> 10 then raise exception 'Completed generation refunded'; end if;
end $$;
rollback;
