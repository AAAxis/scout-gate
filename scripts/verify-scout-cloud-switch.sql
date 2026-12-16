\set ON_ERROR_STOP on
begin;
create role anon;
create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql as $$
  select current_setting('test.user',true)::uuid
$$;
create table public.organizations(id uuid primary key);
create table public.org_members(org_id uuid, user_id uuid, role text);
insert into public.organizations values ('00000000-0000-0000-0000-000000000001');
insert into public.org_members values
  ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002','owner'),
  ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000003','member');
\ir ../supabase/migrations/20261216152714_scout_cloud_enabled.sql
grant select on public.organizations to authenticated;
set local role authenticated;
do $$
declare
  org constant uuid := '00000000-0000-0000-0000-000000000001';
begin
  if (select scout_cloud_enabled from public.organizations where id=org) is not true then raise exception 'Default changed'; end if;
  perform set_config('test.user','00000000-0000-0000-0000-000000000003',true);
  begin
    perform public.set_scout_cloud_enabled(org,false);
    raise exception 'Member disabled the workspace';
  exception when insufficient_privilege then null;
  end;
  perform set_config('test.user','00000000-0000-0000-0000-000000000002',true);
  perform public.set_scout_cloud_enabled(org,false);
  if (select scout_cloud_enabled from public.organizations where id=org) is not false then raise exception 'Disable failed'; end if;
  perform public.set_scout_cloud_enabled(org,true);
  if (select scout_cloud_enabled from public.organizations where id=org) is not true then raise exception 'Resume failed'; end if;
end;
$$;
rollback;
