// Lead finder: the queue the site fills and this app drains.
//
// scoutweb.one turns a chat into a {network, query} search and inserts it as a
// `lead_jobs` row with status 'queued'. This app (src/hooks/useLeadFinder.ts)
// hears the insert over Realtime, claims the row with claim_lead_job -- a
// compare-and-set, so two installs signed in to one workspace never run a job
// twice -- runs the search in a browser profile, writes `leads`, and closes
// the job 'done' or 'failed'. Schema: supabase/migrations/20261206000000_lead_finder.sql.
import {optionalClient, raise, requireClient} from './client';
import type {LeadJobRow} from './rows';

const COLUMNS =
  'id,org_id,chat_id,network,query,status,found,error,runner,profile_id,' +
  'created_by,created_at,started_at,finished_at,headless,purpose,start_url';

export type LeadNetwork = 'linkedin' | 'facebook' | 'instagram' | 'reddit';
export const LEAD_NETWORKS: readonly LeadNetwork[] = ['linkedin', 'facebook', 'instagram', 'reddit'];

export function isLeadNetwork(value: unknown): value is LeadNetwork {
  return typeof value === 'string' && (LEAD_NETWORKS as readonly string[]).includes(value);
}

// The queue as it stands: this workspace's queued jobs, oldest first. Read on
// start and on every (re)subscribe, which is what makes "jobs stay queued
// while the app is closed" work -- Realtime only carries inserts that happen
// while the socket is up.
export async function listQueued(orgId: string, limit = 50): Promise<LeadJobRow[]> {
  const client = optionalClient();
  if (!client) {
    return [];
  }
  const {data, error} = await client
      .from('lead_jobs')
      .select(COLUMNS)
      .eq('org_id', orgId)
      .eq('status', 'queued')
      .order('created_at', {ascending: true})
      .limit(limit);
  raise(error, 'leadJobs.listQueued');
  return (data || []) as unknown as LeadJobRow[];
}

// Moves a job from 'queued' to 'running' and returns it, or null when another
// install (or an earlier pass of this one) got there first.
//
// The RPC returns a single composite. When the UPDATE matched nothing PostgREST
// answers with null or with a record of nulls depending on version, so "has an
// id" is the test, not "is truthy".
export async function claim(
    orgId: string, jobId: string, runnerLabel: string): Promise<LeadJobRow | null> {
  const client = requireClient();
  const {data, error} = await client.rpc('claim_lead_job', {job: jobId, runner_label: runnerLabel});
  raise(error, 'leadJobs.claim');
  const row = (Array.isArray(data) ? data[0] : data) as LeadJobRow | null;
  if (!row?.id || row.org_id !== orgId) {
    return null;
  }
  return row;
}

// Records which profile a running job is using, so the site can say so.
export async function setProfile(orgId: string, jobId: string, profileId: string): Promise<void> {
  const client = requireClient();
  const {error} = await client
      .from('lead_jobs')
      .update({profile_id: profileId})
      .eq('org_id', orgId)
      .eq('id', jobId);
  raise(error, 'leadJobs.setProfile');
}

// The terminal write. Guarded on status 'running' so a job someone deleted or
// reset by hand mid-run is not resurrected as done.
export async function finish(
    orgId: string,
    jobId: string,
    outcome: {status: 'done'; found: number} | {status: 'failed'; error: string},
): Promise<void> {
  const client = requireClient();
  const patch = outcome.status === 'done' ?
    {status: 'done', found: outcome.found, error: null, finished_at: new Date().toISOString()} :
    {status: 'failed', error: outcome.error.slice(0, 300), finished_at: new Date().toISOString()};
  const {error} = await client
      .from('lead_jobs')
      .update(patch)
      .eq('org_id', orgId)
      .eq('id', jobId)
      .eq('status', 'running');
  raise(error, 'leadJobs.finish');
}

// Jobs this install claimed and never closed -- the app quit or crashed mid-
// search. Closed as failed rather than re-queued: a search that took the app
// down once should not silently run again. `olderThanMs` keeps a search that
// is genuinely still running (a second window, a slow page) out of it; one
// takes well under two minutes.
export async function failAbandoned(
    orgId: string, runnerLabel: string, olderThanMs: number): Promise<void> {
  const client = optionalClient();
  if (!client) {
    return;
  }
  const {error} = await client
      .from('lead_jobs')
      .update({
        status: 'failed',
        error: 'Scout Web closed before the search finished. Run it again.',
        finished_at: new Date().toISOString(),
      })
      .eq('org_id', orgId)
      .eq('status', 'running')
      .eq('runner', runnerLabel)
      .lt('started_at', new Date(Date.now() - olderThanMs).toISOString());
  raise(error, 'leadJobs.failAbandoned');
}

export type LeadInsert = {
  job_id: string;
  network: LeadNetwork;
  query: string;
  name: string | null;
  headline: string | null;
  url: string | null;
  profile_url: string | null;
  body: string | null;
  photo: string | null;
  dedupe_key: string;
  // 'comment' when the lead is a comment on a post; context = that post's text.
  kind?: 'post' | 'comment';
  context?: string | null;
};

// Writes what a search found and returns how many were NEW.
//
// One statement for the batch -- the one place in src/db/ that writes more than
// one row, and safe for the reason the one-row rule exists: every row is an
// insert of its own key, never a read-modify-write. ignoreDuplicates makes it
// `on conflict (org_id, dedupe_key) do nothing`, so a post found again (or one
// the user archived) stays exactly as it is, and the returned rows are only
// the inserted ones -- which is the count the site shows as "found".
export async function insertLeads(orgId: string, leads: LeadInsert[]): Promise<number> {
  if (leads.length === 0) {
    return 0;
  }
  const client = requireClient();
  const {data, error} = await client
      .from('leads')
      .upsert(leads.map((lead) => ({...lead, org_id: orgId, status: 'new'})), {
        onConflict: 'org_id,dedupe_key',
        ignoreDuplicates: true,
      })
      .select('id');
  raise(error, 'leadJobs.insertLeads');
  return (data || []).length;
}

// New jobs for this workspace, as they are inserted. `onStatus` hears the
// channel's state so the caller can re-read the queue after a (re)connect --
// an insert made while the socket was down is never replayed.
//
// RLS applies to Realtime, and the filter is belt-and-braces on top of it, the
// same way every query in this layer filters on org_id.
export function subscribeQueued(
    orgId: string,
    onInsert: (job: LeadJobRow) => void,
    onStatus: (status: string) => void,
): () => void {
  const client = optionalClient();
  if (!client) {
    return () => undefined;
  }
  const channel = client
      .channel(`lead_jobs:${orgId}`)
      .on('postgres_changes',
          {event: 'INSERT', schema: 'public', table: 'lead_jobs', filter: `org_id=eq.${orgId}`},
          (payload) => onInsert(payload.new as LeadJobRow))
      .subscribe((status) => onStatus(status));
  return () => {
    void client.removeChannel(channel);
  };
}

// One step of a running search, for the website's live view: the screenshot
// goes to the private lead-shots bucket at <org>/<job>/<step>-<time>.jpg, then a
// lead_job_steps row points at it. Schema: 20261207060000_lead_job_steps.sql.
export async function addStep(
    orgId: string, jobId: string, step: number, label: string, jpegBase64: string | null): Promise<void> {
  const client = requireClient();
  let shotPath: string | null = null;
  if (jpegBase64) {
    const bytes = Uint8Array.from(atob(jpegBase64), (c) => c.charCodeAt(0));
    // Unique per capture: a re-run job must not collide with its earlier shots.
    const path = `${orgId}/${jobId}/${step}-${Date.now()}.jpg`;
    const {error} = await client.storage.from('lead-shots')
        .upload(path, bytes, {contentType: 'image/jpeg', upsert: false});
    if (!error) {
      shotPath = path;
    } else {
      console.warn('[leads] screenshot upload failed', error.message);
    }
  }
  const {error} = await client.from('lead_job_steps').insert({
    org_id: orgId,
    job_id: jobId,
    step,
    label: label.slice(0, 200),
    shot_path: shotPath,
  });
  raise(error, 'leadJobs.addStep');
}

// Leads found and not archived: the website's count next to New chat.
export async function countNewLeads(orgId: string): Promise<number> {
  const client = optionalClient();
  if (!client) {
    return 0;
  }
  const {count, error} = await client
      .from('leads' as never)
      .select('id', {count: 'exact', head: true})
      .eq('org_id', orgId)
      .eq('status', 'new');
  raise(error, 'leadJobs.countNewLeads');
  return count ?? 0;
}
