-- Pexels photos in the websites and apps made in New chat (scout-web
-- lib/pexels.ts). Each workspace puts in its own free key on the Extensions page.
--
--   sealed   the key, encrypted by scout-web (AES-GCM) before it lands here.
--   last4    its last characters, to tell keys apart on the page.
--   enabled  the switch on the card. It is here and not in
--            organizations.built_in_extensions, because the desktop app reads
--            that one to load browser extensions.
--
-- No policies: only the service role reads or writes it. Until this has run, the
-- site builds without photos, as before.

create table if not exists public.pexels_keys (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  sealed text not null,
  last4 text not null check (char_length(last4) = 4),
  enabled boolean not null default true,
  saved_by uuid,
  saved_at timestamptz not null default now()
);

alter table public.pexels_keys enable row level security;
revoke all on public.pexels_keys from anon, authenticated;
grant all on public.pexels_keys to service_role;
