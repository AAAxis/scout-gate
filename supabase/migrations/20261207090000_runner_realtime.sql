-- The website's "Where your jobs run" card follows its workspace's cloud seat
-- (pending -> running) live. RLS (members of the workspace) applies.
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'runner_assignments') then
    alter publication supabase_realtime add table public.runner_assignments;
  end if;
end $$;
