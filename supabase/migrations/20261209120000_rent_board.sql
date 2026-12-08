-- Public rent board (scoutweb.one/rent): apartments and rooms for rent that
-- rent searches found in Facebook groups and similar posts, published without
-- the poster's name. Works like the job board (20261208170000_job_board.sql):
-- the published email/phone live in a separate table only signed-in users read.

-- The photos a search saw on each post (Facebook CDN URLs, which expire: the
-- board copies the ones it publishes to storage).
alter table public.leads add column if not exists images text[] not null default '{}';
-- A search can now look for rentals as well as customers and jobs.
alter table public.lead_jobs drop constraint if exists lead_jobs_purpose_check;
alter table public.lead_jobs add constraint lead_jobs_purpose_check check (purpose in ('leads', 'jobs', 'rent'));

create table if not exists public.rent_listings (
  id uuid primary key default gen_random_uuid(),
  fingerprint text not null unique,          -- one listing per post, however many searches found it
  lead_id uuid references public.leads(id) on delete set null,
  title text not null,
  category text not null default 'other'
    check (category in ('room', 'studio', 'small', 'large', 'sublet', 'house', 'other')),
  city text,
  neighborhood text,
  price integer check (price is null or price between 0 and 1000000),
  currency text not null default 'ILS',
  rooms numeric(3, 1) check (rooms is null or rooms between 0 and 20),
  size_sqm integer check (size_sqm is null or size_sqm between 1 and 2000),
  entry_date date,
  furnished boolean,                         -- null = the post doesn't say
  features text[] not null default '{}',     -- parking, balcony, mamad, elevator, pets...
  images text[] not null default '{}',       -- public URLs of the post's photos, copied to storage bucket rent-photos
  country text,
  language text,
  network text not null,
  excerpt text,                              -- the post with emails and phone numbers removed
  post_url text,
  posted_at timestamptz not null default now(),
  hidden boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists rent_listings_board on public.rent_listings (category, posted_at desc) where not hidden;
create index if not exists rent_listings_recent on public.rent_listings (posted_at desc) where not hidden;
alter table public.rent_listings enable row level security;
drop policy if exists rent_listings_public_read on public.rent_listings;
create policy rent_listings_public_read on public.rent_listings for select to anon, authenticated using (not hidden);
grant select on public.rent_listings to anon, authenticated;

create table if not exists public.rent_listing_contacts (
  listing_id uuid primary key references public.rent_listings(id) on delete cascade,
  email text,
  phone text,
  contact_line text
);
alter table public.rent_listing_contacts enable row level security;
drop policy if exists rent_listing_contacts_signed_in on public.rent_listing_contacts;
create policy rent_listing_contacts_signed_in on public.rent_listing_contacts for select to authenticated
  using (exists (select 1 from public.rent_listings l where l.id = listing_id and not l.hidden));
grant select on public.rent_listing_contacts to authenticated;
revoke all on public.rent_listing_contacts from anon;

-- Listing photos, copied from the post when it's published (Facebook's own image
-- links expire after a few days). Public read; only the service role writes.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('rent-photos', 'rent-photos', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- The finish hook (POST /api/jobs/hook) now fires for rent searches too; the
-- route publishes each search to its own board.
create or replace function private.lead_jobs_jobs_done() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  if new.purpose in ('jobs', 'rent') and new.status = 'done' and old.status is distinct from 'done' and new.found > 0 then
    perform net.http_post(
      url := 'https://www.scoutweb.one/api/jobs/hook',
      body := jsonb_build_object('jobId', new.id),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-hook-secret', (select value from private.app_secrets where name = 'jobs_hook')),
      timeout_milliseconds := 10000);
  end if;
  return new;
end $$;
