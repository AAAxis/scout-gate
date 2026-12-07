-- Which computers run the Scout Web desktop app, so the website can show
-- "Connected" with each device, its public IP and when it was last seen.
--
-- The desktop app calls desktop_heartbeat() about once a minute while it is
-- open and signed in, and desktop_signed_out() when it signs out or quits.
-- The IP is taken from the request headers on the server, never from the app.
-- Members of a workspace see the devices checking in to it; nothing on the
-- client writes the table directly.

create table if not exists public.desktop_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  org_id uuid references public.organizations(id) on delete set null,
  device_id text not null check (char_length(device_id) between 8 and 128),
  name text check (char_length(name) <= 120),
  platform text check (char_length(platform) <= 40),
  app_version text check (char_length(app_version) <= 40),
  ip text,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  signed_out_at timestamptz,
  unique (user_id, device_id)
);

create index if not exists desktop_devices_org_idx on public.desktop_devices (org_id, last_seen_at desc);

alter table public.desktop_devices enable row level security;

drop policy if exists "desktop_devices_select" on public.desktop_devices;
create policy "desktop_devices_select" on public.desktop_devices
  for select to authenticated using (org_id is not null and public.is_org_member(org_id));

revoke insert, update, delete on public.desktop_devices from anon, authenticated;

-- The caller's public IP as the API gateway saw it.
create or replace function public._request_ip()
returns text
language sql
stable
as $$
  select nullif(trim(coalesce(
    (current_setting('request.headers', true)::json ->> 'cf-connecting-ip'),
    split_part(current_setting('request.headers', true)::json ->> 'x-forwarded-for', ',', 1),
    (current_setting('request.headers', true)::json ->> 'x-real-ip')
  )), '');
$$;

-- "I'm open and signed in." Records the device against the caller's active
-- workspace. Returns the workspace id it was recorded for.
create or replace function public.desktop_heartbeat(p_device_id text, p_name text default null, p_platform text default null, p_version text default null)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  uid uuid := auth.uid();
  org uuid;
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_device_id is null or char_length(p_device_id) not between 8 and 128 then
    raise exception 'bad device id' using errcode = '22023';
  end if;
  org := public.active_org();
  insert into public.desktop_devices as d (user_id, org_id, device_id, name, platform, app_version, ip, last_seen_at, signed_out_at)
  values (uid, org, p_device_id, left(p_name, 120), left(p_platform, 40), left(p_version, 40), public._request_ip(), now(), null)
  on conflict (user_id, device_id) do update
     set org_id = excluded.org_id,
         name = coalesce(excluded.name, d.name),
         platform = coalesce(excluded.platform, d.platform),
         app_version = coalesce(excluded.app_version, d.app_version),
         ip = coalesce(excluded.ip, d.ip),
         last_seen_at = now(),
         signed_out_at = null;
  return org;
end $$;

-- "I'm signing out / quitting." The device stays listed as last seen.
create or replace function public.desktop_signed_out(p_device_id text)
returns void
language sql
security definer
set search_path to 'public', 'pg_temp'
as $$
  update public.desktop_devices set signed_out_at = now()
   where user_id = auth.uid() and device_id = p_device_id;
$$;

revoke all on function public._request_ip() from public, anon, authenticated;
revoke all on function public.desktop_heartbeat(text, text, text, text) from public, anon;
revoke all on function public.desktop_signed_out(text) from public, anon;
grant execute on function public.desktop_heartbeat(text, text, text, text) to authenticated;
grant execute on function public.desktop_signed_out(text) to authenticated;

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'desktop_devices') then
    alter publication supabase_realtime add table public.desktop_devices;
  end if;
end $$;
