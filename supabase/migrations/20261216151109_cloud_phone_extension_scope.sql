-- Deployment and management use existing service-role routes. The agent needs a separate, explicit phone grant.
alter table public.android_phones
  add column if not exists linux_tools_enabled boolean not null default false;
