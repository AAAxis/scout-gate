// The lead finder's desktop half: drains the workspace's lead_jobs queue.
//
// scoutweb.one inserts a job ('queued', {network, query}); this hook hears it
// over Supabase Realtime -- and re-reads the queue on every (re)subscribe, so a
// job queued while the app was closed runs when it opens -- then, one job at a
// time:
//
//   claim_lead_job          compare-and-set; null means another install has it
//   pick a profile          the actor the website chose for the job, else
//                           one whose name or tags mention the network
//   headless                a job marked headless launches its browser hidden
//   launch it               the automation-run path: buildLaunchPayload with a
//                           reserved --remote-debugging-port, or reuse a window
//                           that is already debuggable
//   search                  electron/leads/search.cjs, in a tab of its own
//   write leads             upsert on (org_id, dedupe_key), duplicates ignored
//   close the job           'done' with the number of NEW leads, or 'failed'
//                           with a sentence a person can act on
//
// The main process never sees Supabase; it only drives the browser.
import {useEffect, useRef} from 'react';
import * as db from '../db';
import type {LeadInsert, LeadNetwork} from '../db/leadJobs';
import type {LeadJobRow} from '../db/rows';
import {openProfileSession} from '../lib/profileSession';
import {NETWORK_LABEL, pickLeadProfile} from '../lib/leadProfiles';
import {native} from '../native';
import type {LeadSearchPost} from '../native';
import {outreachNative} from '../outreach/native';
import {useOrg} from '../org';
import {canFindLeads} from '../plans';
import type {WorkspaceValue} from '../workspace/WorkspaceProvider';

// Which plans may queue searches lives in src/plans.ts (canFindLeads), the
// same rule as public.org_can_find_leads(). The database enforces it; this only
// keeps a workspace from holding a Realtime channel it can never use.

const PROFILES_WAIT_MS = 20_000;
const ABANDONED_AFTER_MS = 5 * 60 * 1000;

function trimmed(value: string | null | undefined, max: number): string | null {
  const text = (value || '').trim();
  return text ? text.slice(0, max) : null;
}

function toLead(job: LeadJobRow, network: LeadNetwork, post: LeadSearchPost): LeadInsert {
  return {
    job_id: job.id,
    network,
    query: job.query,
    name: trimmed(post.name, 300),
    headline: trimmed(post.headline, 500),
    url: post.url || post.profileUrl || null,
    profile_url: post.profileUrl || null,
    body: trimmed(post.text, 4000),
    photo: post.photo || null,
    dedupe_key: post.dedupeKey,
    kind: post.kind === 'comment' ? 'comment' : 'post',
    context: trimmed(post.context, 1000),
  };
}

export function useLeadFinder(workspace: WorkspaceValue) {
  const org = useOrg();
  const orgId = org.orgId;
  const eligible = Boolean(org.org && canFindLeads(org.org.plan));

  // Read through refs so the queue loop always sees the latest cloud state
  // (profiles, proxies) without resubscribing whenever it changes.
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const orgIdRef = useRef(orgId);
  orgIdRef.current = orgId;

  useEffect(() => {
    if (!orgId || !eligible || !native?.runLeadSearch || !db.supabase) {
      return;
    }
    const bridge = native;
    let stopped = false;
    const queue: string[] = [];
    const seen = new Set<string>();
    let draining = false;
    let runnerLabel = '';
    // Steps of the running search, uploaded in order for the website's live view.
    let steps = Promise.resolve();
    const offStep = bridge.onLeadStep?.(({jobId, step, label, jpeg}) => {
      const activeOrg = orgIdRef.current;
      if (!activeOrg) {
        return;
      }
      steps = steps.then(() => db.leadJobs.addStep(activeOrg, jobId, step, label, jpeg))
          .catch((error) => console.warn('[leads] step', jobId, step, error));
    });

    const enqueue = (job: Pick<LeadJobRow, 'id' | 'status'>) => {
      if (job.status !== 'queued' || seen.has(job.id)) {
        return;
      }
      seen.add(job.id);
      queue.push(job.id);
      void drain();
    };

    async function refill() {
      try {
        for (const job of await db.leadJobs.listQueued(orgId as string)) {
          enqueue(job);
        }
      } catch (error) {
        console.warn('[leads] could not read the queue', error);
      }
    }

    async function drain() {
      if (draining) {
        return;
      }
      draining = true;
      try {
        while (queue.length > 0 && !stopped && orgIdRef.current === orgId) {
          const jobId = queue.shift() as string;
          await runJob(orgId as string, jobId).catch((error) => {
            // Never got as far as a claim (offline, say): let the next poll
            // offer it again.
            seen.delete(jobId);
            console.warn('[leads] job', jobId, error);
          });
        }
      } finally {
        draining = false;
      }
    }

    async function runJob(activeOrgId: string, jobId: string) {
      // The workspace runs its jobs on a cloud machine (or this is a person's
      // app and it chose another): leave the job for the install that should.
      if (!(await db.runners.shouldRunJobs(activeOrgId))) {
        seen.delete(jobId);
        return;
      }
      // No browser here yet: leave it queued, and offer to download one.
      if (native?.requireBrowser && !(await native.requireBrowser())) {
        seen.delete(jobId);
        return;
      }
      const job = await db.leadJobs.claim(activeOrgId, jobId, runnerLabel);
      if (!job) {
        return; // another install took it, or it is no longer queued
      }
      try {
        await runClaimed(activeOrgId, job);
      } catch (error) {
        // Claimed means ours to close: a throw here must not leave the job
        // 'running' for the site to show forever.
        const message = error instanceof Error ? error.message : String(error);
        await db.leadJobs.finish(activeOrgId, job.id, {status: 'failed', error: message})
            .catch(() => undefined);
      }
    }

    async function runClaimed(activeOrgId: string, job: LeadJobRow) {
      const fail = (error: string) =>
        db.leadJobs.finish(activeOrgId, job.id, {status: 'failed', error});
      const network = job.network as LeadNetwork;
      if (!NETWORK_LABEL[network]) {
        await fail(`Unknown network "${job.network}".`);
        return;
      }
      // A job queued while the app was closed is claimed on start, often before
      // the workspace's profiles have loaded: wait for them (bounded) rather
      // than fail it as "no profile for LinkedIn".
      for (let waited = 0; waited < PROFILES_WAIT_MS; waited += 500) {
        const {data} = workspaceRef.current;
        if (data.orgId === activeOrgId && !data.loading && data.state.profiles.length > 0) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      const {state} = workspaceRef.current.data;
      // The website sets profile_id when the user picked the actor themself.
      if (job.profile_id) {
        const chosen = state.profiles.find((p) => p.id === job.profile_id);
        if (!chosen) {
          await fail('The actor chosen for this search no longer exists. Pick another and search again.');
          return;
        }
      }
      const profile = job.profile_id ?
        state.profiles.find((p) => p.id === job.profile_id) :
        pickLeadProfile(state.profiles, network);
      if (!profile) {
        await fail(`No agent is set up for ${NETWORK_LABEL[network]}. ` +
          `Name or tag an agent "${NETWORK_LABEL[network]}", or pick an agent for this search on scoutweb.one.`);
        return;
      }
      await db.leadJobs.setProfile(activeOrgId, job.id, profile.id).catch(() => undefined);

      const session = await openProfileSession(
          workspaceRef.current, orgId || '', profile, 'search again', {headless: Boolean(job.headless)});
      if (!session.ok) {
        await fail(session.error);
        return;
      }
      const result = await bridge.runLeadSearch!({
        jobId: job.id,
        profileId: profile.id,
        profileName: profile.name,
        cdpUrl: session.cdpUrl,
        network,
        query: job.query,
        closeAfter: session.launched,
        startUrl: job.start_url || null,
        purpose: job.purpose || 'leads',
      });
      if (!result.ok) {
        await fail(result.error);
        return;
      }
      const found = await db.leadJobs.insertLeads(
          activeOrgId, result.posts.map((post) => toLead(job, network, post)));
      // Main's receipt contains actual search outputs, never renderer-selected targets.
      await outreachNative?.outreachAttestSearch?.(job.id).catch(() => undefined);
      await db.leadJobs.finish(activeOrgId, job.id, {status: 'done', found});
    }

    let unsubscribe: () => void = () => undefined;
    void (async () => {
      runnerLabel = (await bridge.deviceLabel?.()) || 'Scout Web';
      if (stopped) {
        return;
      }
      await db.leadJobs.failAbandoned(orgId, runnerLabel, ABANDONED_AFTER_MS)
          .catch((error) => console.warn('[leads] could not close abandoned jobs', error));
      unsubscribe = db.leadJobs.subscribeQueued(orgId, enqueue, (status) => {
        // SUBSCRIBED fires on the first join and again after every reconnect;
        // anything inserted while the socket was down is only in the table.
        if (status === 'SUBSCRIBED') {
          void refill();
        }
      });
    })();

    // A slow poll under the socket: Realtime can sit in CHANNEL_ERROR on a
    // network that blocks websockets, and a queued job must still run.
    const poll = setInterval(() => void refill(), 60_000);

    return () => {
      stopped = true;
      clearInterval(poll);
      unsubscribe();
      offStep?.();
    };
  }, [orgId, eligible]);
}
