// Where a workspace's jobs run (organizations.runner_mode): on a Scout cloud
// machine, or in the desktop app on members' computers. should_run_jobs()
// answers for this install -- a cloud runner always runs its own workspace, a
// person's app only when the workspace chose the desktop.
import {requireClient} from './client';

const cache = new Map<string, {at: number; value: boolean}>();
const TTL_MS = 30_000;

export async function shouldRunJobs(orgId: string): Promise<boolean> {
  const hit = cache.get(orgId);
  if (hit && Date.now() - hit.at < TTL_MS) {
    return hit.value;
  }
  const client = requireClient();
  const {data, error} = await client.rpc('should_run_jobs', {p_org: orgId});
  // Unsure (offline, say) means don't: a job taken here would run in the wrong
  // place, while one left alone is picked up by the right install.
  const value = !error && data === true;
  cache.set(orgId, {at: Date.now(), value});
  return value;
}
