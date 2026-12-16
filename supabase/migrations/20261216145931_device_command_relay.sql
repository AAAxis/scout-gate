create schema scout_device_relay;
revoke all on schema scout_device_relay from public, anon;
grant usage on schema scout_device_relay to authenticated;

create table scout_device_relay.listeners (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  runner_user_id uuid not null references auth.users(id) on delete cascade,
  last_seen_at timestamptz not null
);
create table scout_device_relay.jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  runner_user_id uuid not null references auth.users(id) on delete cascade,
  command text not null check (command in ('status', 'uptime')),
  state text not null default 'queued' check (state in ('queued', 'running', 'done', 'failed')),
  result text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '45 seconds'
);
alter table scout_device_relay.listeners enable row level security;
alter table scout_device_relay.jobs enable row level security;
revoke all on all tables in schema scout_device_relay from public, anon, authenticated;
create index device_command_queue on scout_device_relay.jobs (org_id, runner_user_id, created_at) where state = 'queued';
create index device_command_owner on scout_device_relay.jobs (user_id, created_at);

create function scout_device_relay.dispatch(
  p_org uuid, p_operation text, p_job uuid, p_command text, p_result text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  assigned uuid;
  job scout_device_relay.jobs;
begin
  if uid is null or p_org is null or public.active_org() is distinct from p_org then
    raise exception 'Select your active workspace.' using errcode = '42501';
  end if;

  select a.user_id into assigned from public.runner_assignments a
    join public.org_members m on m.org_id = a.org_id and m.user_id = a.user_id and m.role = 'runner'
    join public.runners r on r.id = a.runner_id and r.status <> 'retired'
    where a.org_id = p_org;

  if p_operation in ('listen', 'complete', 'fail') then
    if assigned is distinct from uid then
      raise exception 'The workspace runner must complete this action.' using errcode = '42501';
    end if;

    if p_operation = 'listen' then
      insert into scout_device_relay.listeners as l (org_id, runner_user_id, last_seen_at)
        values (p_org, uid, now())
        on conflict (org_id) do update set runner_user_id = excluded.runner_user_id, last_seen_at = excluded.last_seen_at
        where l.runner_user_id <> excluded.runner_user_id or l.last_seen_at < now() - interval '15 seconds';
      update scout_device_relay.jobs set state = 'running'
        where id = (
          select id from scout_device_relay.jobs where org_id = p_org and runner_user_id = uid
            and state = 'queued' and expires_at > now()
            and exists (select 1 from public.org_members m where m.org_id = p_org
              and m.user_id = jobs.user_id and m.role <> 'runner')
          order by created_at for update skip locked limit 1
        ) returning * into job;
      if not found then return null; end if;
      return jsonb_build_object('id', job.id, 'command', job.command);
    end if;

    update scout_device_relay.jobs set state = case when p_operation = 'complete' then 'done' else 'failed' end,
      result = left(p_result, 256)
      where id = p_job and org_id = p_org and runner_user_id = uid and state = 'running' and expires_at > now();
    return to_jsonb(found);
  end if;

  if not exists (select 1 from public.org_members m where m.org_id = p_org and m.user_id = uid and m.role <> 'runner') then
    raise exception 'Workspace membership is required.' using errcode = '42501';
  end if;

  if p_operation = 'enqueue' then
    if p_command is null or p_command not in ('status', 'uptime') then
      raise exception 'Unsupported device command.' using errcode = '22023';
    end if;
    if not exists (select 1 from scout_device_relay.listeners where org_id = p_org and runner_user_id = assigned
      and last_seen_at > now() - interval '45 seconds') then
      raise exception 'This execution session is offline. Try again when it is online.' using errcode = '22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended(uid::text, 83681));
    delete from scout_device_relay.jobs where user_id = uid and created_at < now() - interval '1 day';
    if (select count(*) from scout_device_relay.jobs where user_id = uid and created_at > now() - interval '1 minute') >= 6 then
      raise exception 'Wait a minute before sending more device commands.' using errcode = '22023';
    end if;
    insert into scout_device_relay.jobs (user_id, org_id, runner_user_id, command)
      values (uid, p_org, assigned, p_command) returning * into job;
    return jsonb_build_object('id', job.id);
  end if;

  if p_operation = 'result' then
    select * into job from scout_device_relay.jobs where id = p_job and user_id = uid and org_id = p_org;
    if not found then return null; end if;
    return jsonb_build_object(
      'state', case when job.state in ('queued', 'running') and job.expires_at <= now() then 'expired' else job.state end,
      'result', job.result
    );
  end if;
  raise exception 'Unknown device operation.' using errcode = '22023';
end;
$$;

create function public.scout_device_command(
  p_org uuid, p_operation text, p_job uuid default null, p_command text default null, p_result text default null
) returns jsonb
language sql security invoker set search_path = ''
as $$
  select scout_device_relay.dispatch(p_org, p_operation, p_job, p_command, p_result);
$$;

revoke all on function scout_device_relay.dispatch(uuid, text, uuid, text, text) from public, anon;
revoke all on function public.scout_device_command(uuid, text, uuid, text, text) from public, anon;
grant execute on function scout_device_relay.dispatch(uuid, text, uuid, text, text) to authenticated;
grant execute on function public.scout_device_command(uuid, text, uuid, text, text) to authenticated;
notify pgrst, 'reload schema';
