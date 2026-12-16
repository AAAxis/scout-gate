begin;

create table public.scout_device_pairings (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  desktop_id uuid not null references public.desktop_devices(id) on delete cascade,
  token_hash bytea not null unique,
  expires_at timestamptz not null,
  phone_id uuid references public.desktop_devices(id) on delete cascade
);
create index scout_device_pairings_owner on public.scout_device_pairings (owner_id, desktop_id);
alter table public.scout_device_pairings enable row level security;
revoke all on public.scout_device_pairings from public, anon, authenticated, service_role;

create function public.scout_begin_device_pair(p_device_id text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  owner uuid := auth.uid();
  workspace uuid := public.active_org();
  desktop public.desktop_devices%rowtype;
  token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  pairing uuid;
  expiry timestamptz := clock_timestamp() + interval '5 minutes';
begin
  if owner is null or workspace is null or not public.is_org_member(workspace) then
    raise exception 'device_pair_unavailable' using errcode = '42501';
  end if;
  select * into desktop from public.desktop_devices
    where user_id = owner and org_id = workspace and device_id = p_device_id
      and lower(platform) in ('macos','darwin','windows','win32','linux')
      and signed_out_at is null and last_seen_at > clock_timestamp() - interval '3 minutes'
    for update;
  if not found then raise exception 'device_pair_desktop_offline'; end if;
  delete from public.scout_device_pairings where owner_id = owner
    and (expires_at < clock_timestamp() or desktop_id = desktop.id);
  insert into public.scout_device_pairings (owner_id, org_id, desktop_id, token_hash, expires_at)
    values (owner, workspace, desktop.id, sha256(convert_to(token, 'UTF8')), expiry) returning id into pairing;
  return jsonb_build_object('id', pairing, 'token', token, 'expiresAt', expiry);
end
$$;

create function public.scout_finish_device_pair(p_token text, p_device_id text, p_name text, p_platform text, p_version text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  owner uuid := auth.uid();
  workspace uuid := public.active_org();
  ticket public.scout_device_pairings%rowtype;
  desktop public.desktop_devices%rowtype;
  phone uuid;
begin
  if owner is null or workspace is null or not public.is_org_member(workspace)
    or p_token is null or p_token !~ '^[0-9a-f]{64}$'
    or p_device_id is null or p_device_id !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    or p_platform is null or p_platform not in ('iOS','iPadOS') then
    raise exception 'device_pair_unavailable' using errcode = '42501';
  end if;
  -- Lock the desktop first, in the same order as token issuance.
  select d.* into desktop from public.desktop_devices d
    join public.scout_device_pairings t on t.desktop_id = d.id
    where t.token_hash = sha256(convert_to(p_token, 'UTF8')) and t.owner_id = owner and t.org_id = workspace
      and d.user_id = owner and d.org_id = workspace and d.signed_out_at is null
      and d.last_seen_at > clock_timestamp() - interval '3 minutes'
    for update of d;
  if not found or desktop.device_id = p_device_id then
    raise exception 'device_pair_unavailable' using errcode = '42501';
  end if;
  select * into ticket from public.scout_device_pairings
    where token_hash = sha256(convert_to(p_token, 'UTF8')) and owner_id = owner and org_id = workspace
      and desktop_id = desktop.id and expires_at > clock_timestamp()
    for update;
  if not found then raise exception 'device_pair_expired'; end if;
  if ticket.phone_id is not null then
    if not exists (select 1 from public.desktop_devices d where d.id = ticket.phone_id
      and d.user_id = owner and d.org_id = workspace and d.device_id = p_device_id) then
      raise exception 'device_pair_already_used';
    end if;
  else
    perform public.desktop_heartbeat(p_device_id, p_name, p_platform, p_version);
    select id into phone from public.desktop_devices
      where user_id = owner and org_id = workspace and device_id = p_device_id;
    if phone is null then raise exception 'device_pair_unavailable'; end if;
    update public.scout_device_pairings set phone_id = phone where id = ticket.id;
  end if;
  return jsonb_build_object('desktopName', coalesce(desktop.name, 'Scout Desktop'));
end
$$;

create function public.scout_device_pair_status(p_pairing uuid)
returns text language sql stable security definer set search_path = pg_catalog, public as $$
  select coalesce((select case when t.phone_id is not null then 'connected'
     when t.expires_at > now() and d.signed_out_at is null then 'waiting' else 'expired' end
   from public.scout_device_pairings t join public.desktop_devices d on d.id = t.desktop_id
   where t.id = p_pairing and t.owner_id = auth.uid() and d.user_id = t.owner_id and d.org_id = t.org_id
     and t.org_id = public.active_org() and public.is_org_member(t.org_id)), 'expired');
$$;

create function public.scout_cancel_device_pair(p_pairing uuid)
returns void language sql security definer set search_path = pg_catalog, public as $$
  delete from public.scout_device_pairings where id = p_pairing and owner_id = auth.uid() and phone_id is null;
$$;

revoke all on function public.scout_begin_device_pair(text), public.scout_finish_device_pair(text,text,text,text,text),
  public.scout_device_pair_status(uuid), public.scout_cancel_device_pair(uuid) from public, anon, authenticated, service_role;
grant execute on function public.scout_begin_device_pair(text), public.scout_finish_device_pair(text,text,text,text,text),
  public.scout_device_pair_status(uuid), public.scout_cancel_device_pair(uuid) to authenticated;
commit;
