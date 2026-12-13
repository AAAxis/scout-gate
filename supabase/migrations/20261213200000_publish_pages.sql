-- Pages Developer made that are online, at https://<slug>.scoutweb.one.
--
-- One row per chat, because a chat has one page. page_id is the version being
-- shown, so updating or going back is a change of page_id. Taking a page
-- offline sets offline_at and keeps the row, so nobody else can take an
-- address people already have.
--
-- Members can read their workspace's rows and write none: the site's server
-- writes with the service role after its checks (scout-web
-- app/api/assistants/publish), and reads them to answer visitors.

create table if not exists public.assistant_sites (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  chat_id uuid not null unique references public.lead_chats(id) on delete cascade,
  page_id uuid not null references public.assistant_pages(id) on delete cascade,
  slug text not null unique check (slug ~ '^[a-z0-9]([a-z0-9-]{1,38})[a-z0-9]$'),
  -- Picture addresses the person gave; the only outside pictures the page may load.
  images text[] not null default '{}',
  published_by uuid,
  published_at timestamptz not null default now(),
  offline_at timestamptz
);

create index if not exists assistant_sites_org_idx on public.assistant_sites (org_id);
create index if not exists assistant_sites_page_idx on public.assistant_sites (page_id);

alter table public.assistant_sites enable row level security;
revoke all on public.assistant_sites from anon, authenticated;
grant select on public.assistant_sites to authenticated;
grant all on public.assistant_sites to service_role;
drop policy if exists assistant_sites_select on public.assistant_sites;
create policy assistant_sites_select on public.assistant_sites for select to authenticated using (public.is_org_member(org_id));
