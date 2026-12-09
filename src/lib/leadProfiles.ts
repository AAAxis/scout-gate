// Which browser profile runs a lead search on each network.
//
// The choice belongs to this computer, not the workspace: the search runs in a
// window on this machine, signed in with whatever accounts this machine's
// profiles hold. So the per-network default lives in localStorage, keyed by
// workspace, beside the other per-device settings.
import type {LeadNetwork} from '../db/leadJobs';
import type {ScoutProfile} from '../types';

export const NETWORK_LABEL: Record<LeadNetwork, string> = {
  linkedin: 'LinkedIn',
  facebook: 'Facebook',
  instagram: 'Instagram',
  reddit: 'Reddit',
};

// The bridge's own patterns: a profile named "LinkedIn – Anna", or tagged "fb".
const NETWORK_WORDS: Record<LeadNetwork, RegExp> = {
  linkedin: /linked\s*in|\bli\b/i,
  facebook: /face\s*book|\bfb\b/i,
  instagram: /insta(gram)?|\big\b/i,
  reddit: /reddit/i,
};

export type LeadProfileDefaults = Partial<Record<LeadNetwork, string>>;

const storageKey = (orgId: string) => `scout.leadProfiles.${orgId}`;

export function readLeadProfileDefaults(orgId: string | null): LeadProfileDefaults {
  if (!orgId) {
    return {};
  }
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey(orgId)) || '{}');
    return parsed && typeof parsed === 'object' ? parsed as LeadProfileDefaults : {};
  } catch {
    return {};
  }
}

export function writeLeadProfileDefaults(orgId: string, next: LeadProfileDefaults): void {
  localStorage.setItem(storageKey(orgId), JSON.stringify(next));
}

// Profiles whose name or tags mention the network, in table order.
export function profilesMentioning(profiles: ScoutProfile[], network: LeadNetwork): ScoutProfile[] {
  const words = NETWORK_WORDS[network];
  return profiles.filter((profile) => !profile.deleted_at && (
    words.test(profile.name || '') || (profile.tags || []).some((tag) => words.test(tag))));
}

// The profile a search on `network` runs in: the one picked in Settings when it
// still exists, else the first whose name or tags mention the network. Never
// "any profile" -- launching an arbitrary identity against a social network is
// the wrong failure; a job that says what to set up is the right one. Reddit is
// the exception: its posts and comments are public, so with no Reddit profile
// the search reads them signed out in the first profile.
export function pickLeadProfile(
    profiles: ScoutProfile[],
    network: LeadNetwork,
    defaults: LeadProfileDefaults,
): ScoutProfile | null {
  const chosen = defaults[network];
  const byDefault = chosen ?
    profiles.find((profile) => profile.id === chosen && !profile.deleted_at) :
    undefined;
  return byDefault || profilesMentioning(profiles, network)[0] ||
    (network === 'reddit' ? profiles.find((profile) => !profile.deleted_at) || null : null);
}
