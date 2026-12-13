-- Videos in New chat on scoutweb.one: files people attached and the videos the
-- Video assistant made from them.
--
--   assistant_videos   one row per file; for a made video also its job.
--   chat-videos        private bucket, objects at <org_id>/<uuid>.<ext>.
--
-- Members can read their workspace's rows and write none. The bucket has no
-- policy at all: the site's server hands out links that each open one file for
-- a short time, after its checks (scout-web lib/video/jobs.ts).
--
-- A made video costs 20 credits, taken once, when it is ready. Keep in step
-- with scout-web lib/plans.ts CREDIT_COSTS.video.
--
-- Rows and files go after 30 days. The site deletes them, not this database:
-- deleting a storage.objects row leaves the file behind, still billed.
--
-- Needs 20261214000000_workspace_skills.sql first. Run before the site that uses it
-- is deployed. The site before that keeps working: nothing here changes what it uses.

-- ---------------------------------------------------------------------------
-- The log and the ledger learn the new assistant.

alter table public.assistant_actions drop constraint if exists assistant_actions_assistant_check;
alter table public.assistant_actions add constraint assistant_actions_assistant_check
  check (assistant in ('sales', 'developer', 'image', 'skills', 'video'));

alter table public.credit_ledger drop constraint if exists credit_ledger_reason_check;
alter table public.credit_ledger add constraint credit_ledger_reason_check
  check (reason in ('grant', 'expire', 'pack', 'search', 'lead', 'draft', 'refund', 'admin', 'welcome', 'page', 'image', 'video'));

-- ---------------------------------------------------------------------------

create table if not exists public.assistant_videos (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  -- Null for an attached file: it is uploaded just before its message is saved.
  -- Set null, not cascade, when a chat is deleted: the row is how the site finds the file to delete.
  chat_id uuid references public.lead_chats(id) on delete set null,
  kind text not null check (kind in ('clip', 'audio', 'made')),
  -- Attached: uploading, then ready. Made: working, then done or failed.
  status text not null check (status in ('uploading', 'ready', 'working', 'done', 'failed')),
  path text not null unique check (char_length(path) <= 200),
  mime text not null check (char_length(mime) <= 100),
  bytes bigint not null default 0 check (bytes between 0 and 262144000),
  -- For an attached file, what the browser said. For a made one, what was measured.
  seconds numeric check (seconds between 0 and 360000),
  width integer check (width between 1 and 8192),
  height integer check (height between 1 and 8192),
  title text check (char_length(title) <= 120),
  -- The checked list of edits a video was made with.
  edits jsonb,
  -- Why it failed, as a short code.
  error text check (char_length(error) <= 40),
  -- The chat message a made video answers. One message, one video, one charge.
  ref text check (char_length(ref) between 1 and 200),
  charged integer not null default 0,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (org_id, ref),
  check ((kind = 'made') = (status in ('working', 'done', 'failed'))),
  check (kind <> 'made' or (ref is not null and edits is not null)),
  -- A row can only ever point into its own workspace's folder.
  check (split_part(path, '/', 1) = org_id::text)
);

create index if not exists assistant_videos_org_idx on public.assistant_videos (org_id, kind, created_at desc);
create index if not exists assistant_videos_chat_idx on public.assistant_videos (chat_id);
create index if not exists assistant_videos_age_idx on public.assistant_videos (created_at);
create index if not exists assistant_videos_working_idx on public.assistant_videos (created_at) where status = 'working';

alter table public.assistant_videos enable row level security;
revoke all on public.assistant_videos from anon, authenticated;
grant select on public.assistant_videos to authenticated;
grant all on public.assistant_videos to service_role;
drop policy if exists assistant_videos_select on public.assistant_videos;
create policy assistant_videos_select on public.assistant_videos for select to authenticated using (public.is_org_member(org_id));

-- 250 MB: attached files stop at 200 (the site checks); a finished 5-minute video stays under this.
-- application/json is the worker's short report on a finished job.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-videos', 'chat-videos', false, 262144000, array['video/mp4', 'video/quicktime', 'video/webm', 'audio/mpeg', 'audio/mp4', 'audio/wav', 'application/json'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------------
-- Finishing and charging happen together or not at all. Two people watching the
-- same video can both call this at the same moment: the row lock lets one
-- through, and the other is told it is already done.
--
-- Returns {"charged", "existing"}. Raises NO_CREDITS when the wallet can't pay.
create or replace function public.finish_assistant_video(
  target uuid, p_id uuid, p_bytes bigint, p_seconds numeric, p_width integer, p_height integer)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  vid public.assistant_videos;
  paid integer;
begin
  select * into vid from public.assistant_videos where id = p_id and org_id = target and kind = 'made' for update;
  if vid.id is null then
    raise exception 'no such video in this workspace' using errcode = '42501';
  end if;
  if vid.status <> 'working' then
    return jsonb_build_object('charged', 0, 'existing', true);
  end if;

  paid := public._spend_credits(target, 20, 'video', vid.id::text, false);
  update public.credit_ledger set created_by = vid.created_by where org_id = target and reason = 'video' and ref = vid.id::text;
  update public.assistant_videos
     set status = 'done', bytes = p_bytes, seconds = p_seconds, width = p_width, height = p_height, charged = paid
   where id = vid.id;
  return jsonb_build_object('charged', paid, 'existing', false);
end $$;

-- The site's server only, once the finished file is in storage.
revoke all on function public.finish_assistant_video(uuid, uuid, bigint, numeric, integer, integer) from public, anon, authenticated;
grant execute on function public.finish_assistant_video(uuid, uuid, bigint, numeric, integer, integer) to service_role;
