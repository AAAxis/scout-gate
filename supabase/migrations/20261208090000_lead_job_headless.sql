-- A lead search can run in a hidden (headless) browser instead of a window.
-- profile_id, already set by the desktop when it picks an actor, may now also
-- be set by the website when the user chooses the actor for a search.
alter table public.lead_jobs add column if not exists headless boolean not null default false;
