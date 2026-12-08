-- Public job board (scoutweb.one/jobs). Jobs found by any workspace's job
-- search are published here automatically, without the poster's name; the
-- published email/phone live in a separate table only signed-in users read.
create table if not exists public.job_listings (
  id uuid primary key default gen_random_uuid(),
  fingerprint text not null unique,          -- one listing per job post, however many searches found it
  lead_id uuid references public.leads(id) on delete set null,
  title text not null,
  company text,
  location text,
  category text not null default 'other'
    check (category in ('bar', 'kitchen', 'tech', 'logistics', 'staff', 'sales', 'office', 'other')),
  requirements text[] not null default '{}',
  seniority text,
  language text,
  network text not null,
  excerpt text,                              -- the post with emails and phone numbers removed
  post_url text,
  posted_at timestamptz not null default now(),
  hidden boolean not null default false
);
create index if not exists job_listings_board on public.job_listings (category, posted_at desc) where not hidden;
alter table public.job_listings enable row level security;
drop policy if exists job_listings_public_read on public.job_listings;
create policy job_listings_public_read on public.job_listings for select to anon, authenticated using (not hidden);
grant select on public.job_listings to anon, authenticated;

create table if not exists public.job_listing_contacts (
  listing_id uuid primary key references public.job_listings(id) on delete cascade,
  email text,
  phone text,
  apply_url text,
  contact_line text
);
alter table public.job_listing_contacts enable row level security;
drop policy if exists job_listing_contacts_signed_in on public.job_listing_contacts;
create policy job_listing_contacts_signed_in on public.job_listing_contacts for select to authenticated
  using (exists (select 1 from public.job_listings l where l.id = listing_id and not l.hidden));
grant select on public.job_listing_contacts to authenticated;
revoke all on public.job_listing_contacts from anon;
