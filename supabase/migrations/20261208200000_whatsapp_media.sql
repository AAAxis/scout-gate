-- WhatsApp attachments: photos, videos, voice notes, documents and stickers,
-- in and out of the dashboard Inbox.
--
--   whatsapp_messages.media_*   what was attached, if anything. body keeps the
--                               caption, or a "[photo]"-style label without one,
--                               so thread previews still read.
--   whatsapp-media              private bucket, objects at
--                               <org_id>/<in|out>/<uuid>/<file name>.
--
-- Writes are service-role only, like the messages themselves: scout-web hands
-- the browser a signed upload URL for an outgoing file (after checking the
-- session and plan), and the webhook stores incoming files. Members read their
-- workspace's folder, so the Inbox signs short-lived URLs to show them.

alter table public.whatsapp_messages
  add column if not exists media_kind text
    check (media_kind in ('image', 'video', 'audio', 'document', 'sticker')),
  add column if not exists media_path text check (char_length(media_path) <= 400),
  add column if not exists media_mime text check (char_length(media_mime) <= 200),
  add column if not exists media_name text check (char_length(media_name) <= 255),
  add column if not exists media_size bigint check (media_size >= 0);

comment on column public.whatsapp_messages.media_path is
  'Object in the private whatsapp-media bucket (<org_id>/<in|out>/<uuid>/<name>). Null for text, or for incoming media too large to keep.';

-- 16 MB: WhatsApp's own cap for photos, video and voice. The route checks it
-- first; this backs it up.
insert into storage.buckets (id, name, public, file_size_limit)
values ('whatsapp-media', 'whatsapp-media', false, 16777216)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit;

-- The first folder is the workspace id; a member may read its files.
drop policy if exists "whatsapp_media_select" on storage.objects;
create policy "whatsapp_media_select" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'whatsapp-media'
    and (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
    and public.is_org_member(((storage.foldername(name))[1])::uuid)
  );
-- No insert/update/delete policy: only the service role writes this bucket.
