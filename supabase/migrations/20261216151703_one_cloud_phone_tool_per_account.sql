-- A Scout Cloud extension attaches at most one phone per account and workspace.
create unique index if not exists android_phones_scout_cloud_account
  on public.android_phones (org_id, created_by)
  where linux_tools_enabled;
