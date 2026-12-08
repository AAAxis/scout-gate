// A debuggable window for a profile: the one already open, or a fresh launch
// through the same seam an automation run uses (buildLaunchPayload with a
// reserved --remote-debugging-port and a start-page run token).
//
// Shared by the lead finder (src/hooks/useLeadFinder.ts) and Record
// (src/components/modals/RecordAutomationModal.tsx). `launched` says whether
// this call opened the window, which is what decides whether the caller may
// close it again afterwards -- a window the person already had open is theirs.
import {buildLaunchPayload} from './launch';
import {buildRunTile} from './runTile';
import {startPageAutomations} from './startPageAutomations';
import {native} from '../native';
import type {ScoutProfile} from '../types';
import type {WorkspaceValue} from '../workspace/WorkspaceProvider';

export type ProfileSession = {ok: true; cdpUrl: string; launched: boolean} | {ok: false; error: string};

// `again` finishes the sentence for a window that is open but not
// debuggable: "Close it and <again>." `headless` launches a fresh browser
// with no window; one already open is reused as it is.
export async function openProfileSession(
    workspace: WorkspaceValue, orgId: string, profile: ScoutProfile, again: string,
    {headless = false}: {headless?: boolean} = {}): Promise<ProfileSession> {
  const bridge = native;
  if (!bridge) {
    return {ok: false, error: 'This needs the desktop app.'};
  }
  const existing = await bridge.resolveProfileCdp?.(profile.id);
  if (existing?.running && existing.cdpUrl) {
    return {ok: true, cdpUrl: existing.cdpUrl, launched: false};
  }
  if (await bridge.profileWindowOpen?.(profile.id)) {
    return {
      ok: false,
      error: `Profile "${profile.name}" is open in a window Scout Web can't drive. Close it and ${again}.`,
    };
  }
  const {state} = workspace.data;
  let proxy = null;
  if ((profile.proxy_mode || 'assigned') === 'assigned') {
    proxy = workspace.profiles.proxyFor(profile);
    if (!proxy?.host || !proxy.port) {
      return {ok: false, error: `Profile "${profile.name}" has no working proxy assigned.`};
    }
  }
  const port = await bridge.reserveCdpPort?.();
  if (!port || !bridge.launchProfile) {
    return {ok: false, error: `Could not open a browser for "${profile.name}".`};
  }
  // The start-page credential, minted as every launch mints one, so the
  // window behaves like any other Scout window (proxy card, cookie sync).
  const tiles = startPageAutomations(state.automations, profile)
      .map((tile) => buildRunTile(tile, profile, state.automations));
  const runToken = await bridge.mintRunToken?.(profile.id, profile.name, orgId, port, tiles) || '';
  const apiPort = runToken ? (await bridge.getApiStatus?.())?.port : 0;
  const launched = await bridge.launchProfile(
      buildLaunchPayload(profile, proxy, state,
          runToken && apiPort ? {port: apiPort, token: runToken} : null),
      [`--remote-debugging-port=${port}`, ...(headless ? ['--headless=new'] : [])]);
  if (!launched.ok) {
    return {ok: false, error: launched.error || `Profile "${profile.name}" did not open.`};
  }
  const ready = await bridge.waitForCdp?.(port, 20000);
  if (!ready?.ok || !ready.cdpUrl) {
    return {ok: false, error: `Profile "${profile.name}" opened but never answered. Try again.`};
  }
  return {ok: true, cdpUrl: ready.cdpUrl, launched: true};
}
