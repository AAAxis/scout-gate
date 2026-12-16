-- Run with psql in an empty local database.
\set ON_ERROR_STOP on
begin;
create role anon;
create role authenticated;
create schema auth;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create function public.active_org() returns uuid language sql as $$
  select nullif(current_setting('test.org', true), '')::uuid
$$;
create table public.organizations(id uuid primary key);
create table public.runners(id uuid primary key, status text);
create table public.org_members(org_id uuid, user_id uuid, role text);
create table public.runner_assignments(org_id uuid, user_id uuid, runner_id uuid);
insert into auth.users values ('00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000002'), ('00000000-0000-0000-0000-000000000003');
insert into public.organizations values ('00000000-0000-0000-0000-000000000010');
insert into public.runners values ('00000000-0000-0000-0000-000000000020', 'online');
insert into public.org_members values
  ('00000000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-000000000001', 'owner'),
  ('00000000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-000000000002', 'admin'),
  ('00000000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-000000000003', 'runner');
insert into public.runner_assignments values
  ('00000000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000020');
\ir ../supabase/migrations/20261216145931_device_command_relay.sql

set local role authenticated;
do $$
declare
  workspace constant uuid := '00000000-0000-0000-0000-000000000010';
  owner_id constant text := '00000000-0000-0000-0000-000000000001';
  other_id constant text := '00000000-0000-0000-0000-000000000002';
  runner_id constant text := '00000000-0000-0000-0000-000000000003';
  job uuid;
begin
  perform set_config('test.org', workspace::text, true);
  perform set_config('request.jwt.claim.sub', owner_id, true);
  begin
    perform public.scout_device_command(workspace, 'enqueue', p_command => 'status');
    raise exception 'Offline runner accepted command';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.scout_device_command(workspace, 'listen');
    raise exception 'Owner acted as runner';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub', runner_id, true);
  if public.scout_device_command(workspace, 'listen') is not null then raise exception 'Queue should begin empty'; end if;
  perform set_config('request.jwt.claim.sub', owner_id, true);
  begin
    perform public.scout_device_command(workspace, 'enqueue', p_command => 'other program');
    raise exception 'Unsupported command accepted';
  exception when invalid_parameter_value then null;
  end;
  job := (public.scout_device_command(workspace, 'enqueue', p_command => 'uptime')->>'id')::uuid;
  if job is null then raise exception 'No command receipt'; end if;
  perform set_config('request.jwt.claim.sub', other_id, true);
  if public.scout_device_command(workspace, 'result', p_job => job) is not null then
    raise exception 'Other account saw command result';
  end if;
  perform set_config('request.jwt.claim.sub', runner_id, true);
  perform set_config('test.org', '00000000-0000-0000-0000-000000000011', true);
  begin
    perform public.scout_device_command(workspace, 'listen');
    raise exception 'Runner crossed active workspace';
  exception when insufficient_privilege then null;
  end;
  perform set_config('test.org', workspace::text, true);
  if (public.scout_device_command(workspace, 'listen')->>'id') is distinct from job::text then raise exception 'Runner did not claim command'; end if;
  if public.scout_device_command(workspace, 'listen') is not null then raise exception 'Runner claimed same command twice'; end if;
  if public.scout_device_command(workspace, 'complete', p_job => job, p_result => 'Fixture uptime') is distinct from 'true'::jsonb then
    raise exception 'Runner did not complete command';
  end if;
  perform set_config('request.jwt.claim.sub', owner_id, true);
  if public.scout_device_command(workspace, 'result', p_job => job) is distinct from '{"state":"done","result":"Fixture uptime"}'::jsonb then
    raise exception 'Owner did not receive result';
  end if;
end $$;
rollback;
