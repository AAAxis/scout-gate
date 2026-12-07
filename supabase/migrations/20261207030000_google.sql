-- Google (Gmail + Calendar) for lead outreach and booking. One connection per
-- workspace, made by OAuth from scout-web's Integrations tab.
--
--   google_accounts  what members may see: the connected address, the granted
--                    scopes, who connected it and when.
--   google_tokens    the refresh token, encrypted by scout-web (AES-GCM) before
--                    it lands here. No policies at all: only the service role
--                    reads or writes it, and a database dump alone can't use it.

create table if not exists public.google_accounts (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  email text not null,
  scopes text[] not null default '{}',
  connected_by uuid,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.google_tokens (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  refresh_token text not null,
  updated_at timestamptz not null default now()
);

alter table public.google_accounts enable row level security;
alter table public.google_tokens enable row level security;

drop policy if exists "google_accounts_select" on public.google_accounts;
create policy "google_accounts_select" on public.google_accounts
  for select to authenticated using (public.is_org_member(org_id));

revoke insert, update, delete on public.google_accounts from anon, authenticated;
revoke all on public.google_tokens from anon, authenticated;
