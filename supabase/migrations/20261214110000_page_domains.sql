-- People's own domains for pages Developer made, e.g. mybusiness.com next to
-- https://<slug>.scoutweb.one (assistant_sites).
--
-- One domain per page. Anyone may type any domain, so a row proves nothing
-- until verified_at is set: the site does that after it finds `token` in a TXT
-- record at _scoutweb.<domain>, which only the domain's owner can add. Only a
-- verified domain is added to the hosting or answered, and only one row can
-- hold it.
--
-- Members can read their workspace's rows and write none: the site's server
-- writes with the service role (scout-web app/api/assistants/domain).

create table if not exists public.assistant_domains (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  chat_id uuid not null unique references public.assistant_sites(chat_id) on delete cascade,
  domain text not null check (domain = lower(domain) and length(domain) between 4 and 253),
  token text not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  verified_at timestamptz,
  -- Last time its DNS was seen pointing here; null while it isn't.
  connected_at timestamptz
);

create unique index if not exists assistant_domains_verified_idx on public.assistant_domains (domain) where verified_at is not null;
create index if not exists assistant_domains_org_idx on public.assistant_domains (org_id);

alter table public.assistant_domains enable row level security;
revoke all on public.assistant_domains from anon, authenticated;
grant select on public.assistant_domains to authenticated;
grant all on public.assistant_domains to service_role;
drop policy if exists assistant_domains_select on public.assistant_domains;
create policy assistant_domains_select on public.assistant_domains for select to authenticated using (public.is_org_member(org_id));
