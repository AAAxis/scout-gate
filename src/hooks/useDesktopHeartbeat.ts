// Tells scoutweb.one this computer is open and signed in, so the website can
// show "Connected" and list the workspace's devices with their public IPs.
//
//   desktop_heartbeat     right after sign-in or a workspace switch, then
//                         every 60 s (the site counts a device online if it
//                         was seen in the last 2 minutes)
//   desktop_signed_out    before sign-out (reportDesktopSignedOut, awaited by
//                         the sign-out paths while the session still exists)
//                         and when the app quits (main waits up to 1.5 s)
//
// Every failure is ignored: a missed heartbeat only makes the device look
// offline for a minute, and must never surface as an error in the app.
import {useEffect} from 'react';
import * as db from '../db';
import type {DeviceInfo} from '../db/desktopDevices';
import {native} from '../native';
import {useOrg} from '../org';

const HEARTBEAT_MS = 60_000;

let devicePromise: Promise<DeviceInfo | null> | null = null;
function device(): Promise<DeviceInfo | null> {
  devicePromise ??= native?.deviceInfo ?
    native.deviceInfo().catch(() => null) :
    Promise.resolve(null);
  return devicePromise;
}

// Call before supabase.auth.signOut(): the RPC needs the session. Bounded so a
// slow network never holds up signing out.
export async function reportDesktopSignedOut(): Promise<void> {
  const info = await device();
  if (!info) {
    return;
  }
  await Promise.race([
    db.desktopDevices.signedOut(info.deviceId).catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 1500)),
  ]);
}

export function useDesktopHeartbeat() {
  const org = useOrg();
  const signedIn = Boolean(org.email);
  const orgId = org.orgId;

  useEffect(() => {
    if (!signedIn || !orgId || !native?.deviceInfo || !db.supabase) {
      return;
    }
    let stopped = false;
    const beat = async () => {
      const info = await device();
      if (info && !stopped) {
        await db.desktopDevices.heartbeat(info).catch(() => undefined);
      }
    };
    void beat();
    const timer = setInterval(() => void beat(), HEARTBEAT_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [signedIn, orgId]);

  useEffect(() => {
    const client = db.supabase;
    if (!signedIn || !orgId || !client || !native?.pollOpenClaw) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const {data: {session}} = await client.auth.getSession();
        if (session && !stopped) await native?.pollOpenClaw?.({token: session.access_token, orgId});
      } catch {
        // A later poll can report a buffered reply after a connection interruption.
      } finally {
        if (!stopped) timer = setTimeout(() => void poll(), 2500);
      }
    };
    timer = setTimeout(() => void poll(), 2500);
    return () => { stopped = true; clearTimeout(timer); };
  }, [signedIn, orgId]);

  // Quitting: report the sign-off while signed in, then let main finish.
  useEffect(() => {
    if (!native?.onAppQuitting) {
      return;
    }
    return native.onAppQuitting(() => {
      const done = () => native?.quitReady?.();
      if (!signedIn) {
        done();
        return;
      }
      void reportDesktopSignedOut().finally(done);
    });
  }, [signedIn]);
}
