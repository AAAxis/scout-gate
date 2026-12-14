// Where New chat searches. The website's chat reads it
// (lib/leads/searchSettings.ts there) from the person's account, under the same
// key and with the same rules, so a choice made here is the choice there.
import {LEAD_NETWORKS} from '../db/leadJobs';
import type {LeadNetwork} from '../db/leadJobs';

export const SEARCH_KEY = 'scout_search';

// Reddit is opt-in: every source is a separate 10-credit search.
export const USUAL: LeadNetwork[] = ['linkedin', 'facebook', 'instagram'];

export function cleanSources(raw: unknown): LeadNetwork[] {
  const saved = (raw as {sources?: unknown} | null | undefined)?.sources;
  const sources = LEAD_NETWORKS.filter((s) => Array.isArray(saved) && saved.includes(s));
  return sources.length ? sources : USUAL;
}

/** One source on or off; the last one stays on. */
export const toggled = (on: LeadNetwork[], s: LeadNetwork): LeadNetwork[] =>
  on.includes(s) ? (on.length > 1 ? on.filter((x) => x !== s) : on) : LEAD_NETWORKS.filter((x) => x === s || on.includes(x));
