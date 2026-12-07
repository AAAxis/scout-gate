-- FoxySim (the user's VoIP numbers) connected to a workspace through the
-- "Connect FoxySim" flow on roamjet.net. Scout Web reads numbers, call history
-- and SMS history with a scoped FoxySim access token (read-only for now).
--
--   foxysim_accounts  what members may see: the FoxySim email and numbers.
--   foxysim_tokens    the access token, encrypted by scout-web (AES-GCM) before
--                     it lands here. No policies: service role only.

create table if not exists public.foxysim_accounts (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  email text,
  name text,
  numbers jsonb not null default '[]'::jsonb,
  scopes text[] not null default '{}',
  connected_by uuid,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.foxysim_tokens (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  access_token text not null,
  updated_at timestamptz not null default now()
);

alter table public.foxysim_accounts enable row level security;
alter table public.foxysim_tokens enable row level security;

drop policy if exists "foxysim_accounts_select" on public.foxysim_accounts;
create policy "foxysim_accounts_select" on public.foxysim_accounts
  for select to authenticated using (public.is_org_member(org_id));

revoke insert, update, delete on public.foxysim_accounts from anon, authenticated;
revoke all on public.foxysim_tokens from anon, authenticated;
