alter table public.organizations
  add column if not exists scout_cloud_enabled boolean not null default true;

create or replace function public.set_scout_cloud_enabled(p_org uuid, p_enabled boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or p_enabled is null or not exists (
    select 1 from public.org_members m where m.org_id = p_org and m.user_id = auth.uid() and m.role = 'owner'
  ) then
    raise exception 'OWNER_REQUIRED' using errcode = '42501';
  end if;
  update public.organizations set scout_cloud_enabled = p_enabled where id = p_org;
  return found;
end;
$$;

revoke all on function public.set_scout_cloud_enabled(uuid, boolean) from public, anon;
grant execute on function public.set_scout_cloud_enabled(uuid, boolean) to authenticated;
notify pgrst, 'reload schema';
