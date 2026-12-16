create table if not exists public.scout_kling_videos (
  id uuid primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) <= 100),
  shape text not null check (shape in ('16:9', '9:16', '1:1')),
  state text not null default 'working' check (state in ('working','copying','done','failed')),
  provider_id text check (char_length(provider_id) <= 100),
  credits integer not null default 90 check (credits = 90),
  monthly_credits integer not null,
  period_end timestamptz,
  error text,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table public.scout_kling_videos enable row level security;
revoke all on public.scout_kling_videos from public, anon, authenticated;
grant select, update, delete on public.scout_kling_videos to service_role;
create index if not exists scout_kling_videos_owner on public.scout_kling_videos (org_id, user_id, created_at desc);
create index if not exists scout_kling_videos_active on public.scout_kling_videos (updated_at) where state in ('working','copying');

create or replace function public.reserve_scout_kling_video(p_org uuid, p_user uuid, p_id uuid, p_title text, p_shape text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  job public.scout_kling_videos;
  wallet public.credit_wallets;
begin
  if not exists (select 1 from public.org_members m where m.org_id=p_org and m.user_id=p_user and m.role <> 'runner') then
    raise exception 'NOT_A_MEMBER' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_org::text, 52152));
  select * into job from public.scout_kling_videos where id=p_id;
  if found then
    if job.org_id<>p_org or job.user_id<>p_user then raise exception 'NOT_FOUND' using errcode = '42501'; end if;
    return jsonb_build_object('created',false,'state',job.state);
  end if;
  if exists (select 1 from public.credit_ledger where reason='video' and ref='kling:'||p_id::text) then
    raise exception 'EXPIRED_REQUEST' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.scout_kling_videos where org_id=p_org and state in ('working','copying')) then
    raise exception 'VIDEO_ALREADY_RUNNING' using errcode = 'P0001';
  end if;
  if (select count(*) from public.scout_kling_videos where org_id=p_org and created_at > now()-interval '1 day') >= 6 then
    raise exception 'VIDEO_LIMIT' using errcode = 'P0001';
  end if;
  select * into wallet from public.credit_wallets where org_id=p_org for update;
  if not found or wallet.monthly + wallet.extra < 90 then raise exception 'NO_CREDITS' using errcode = 'P0001'; end if;
  perform public._spend_credits(p_org,90,'video','kling:'||p_id::text,false);
  update public.credit_ledger set created_by=p_user where org_id=p_org and reason='video' and ref='kling:'||p_id::text;
  insert into public.scout_kling_videos (id,org_id,user_id,title,shape,monthly_credits,period_end)
    values (p_id,p_org,p_user,left(p_title,100),p_shape,least(wallet.monthly,90),wallet.period_end);
  return jsonb_build_object('created',true,'state','working');
end;
$$;

create or replace function public.finish_scout_kling_video(p_id uuid, p_result text, p_error text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  job public.scout_kling_videos;
  wallet public.credit_wallets;
  give_monthly integer;
  give_extra integer;
begin
  select * into job from public.scout_kling_videos where id=p_id for update;
  if not found or job.state not in ('working','copying') then return false; end if;
  if p_result='done' and job.state='copying' then
    update public.scout_kling_videos set state='done',updated_at=now() where id=p_id;
    return true;
  end if;
  if p_result is distinct from 'failed' then return false; end if;
  select * into wallet from public.credit_wallets where org_id=job.org_id for update;
  if not found then raise exception 'WALLET_MISSING'; end if;
  give_monthly := case when wallet.period_end is not distinct from job.period_end then job.monthly_credits else 0 end;
  give_extra := job.credits-job.monthly_credits;
  update public.credit_wallets set monthly=monthly+give_monthly,extra=extra+give_extra,updated_at=now()
    where org_id=job.org_id;
  if give_monthly+give_extra>0 then
    insert into public.credit_ledger(org_id,delta,bucket,reason,ref,created_by)
    values(job.org_id,give_monthly+give_extra,
      case when give_monthly=0 then 'extra' when give_extra=0 then 'monthly' else 'mixed' end,
      'refund','kling:'||p_id::text,job.user_id);
  end if;
  update public.scout_kling_videos set state='failed', error=left(p_error,60),updated_at=now() where id=p_id;
  return true;
end;
$$;
revoke all on function public.reserve_scout_kling_video(uuid,uuid,uuid,text,text) from public, anon, authenticated;
revoke all on function public.finish_scout_kling_video(uuid,text,text) from public, anon, authenticated;
grant execute on function public.reserve_scout_kling_video(uuid,uuid,uuid,text,text) to service_role;
grant execute on function public.finish_scout_kling_video(uuid,text,text) to service_role;
notify pgrst, 'reload schema';
