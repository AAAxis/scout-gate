// The two numbers in the menu that the website's pages change: credits left,
// and leads not archived yet. Read again when `changed` does, when the
// window comes to the front, and every minute, like the recent chats.
import {useCallback, useEffect, useRef, useState} from 'react';
import * as db from '../db';
import type {Wallet} from '../db/credits';

const REFRESH_MS = 60_000;

export type SidebarFigures = {wallet: Wallet | null; newLeads: number};
const NONE: SidebarFigures = {wallet: null, newLeads: 0};

export function useSidebarFigures(orgId: string | null, changed: unknown): SidebarFigures {
  const [state, setState] = useState<{orgId: string | null; figures: SidebarFigures}>({orgId: null, figures: NONE});
  const latest = useRef(0);

  const load = useCallback(async () => {
    if (!orgId) return;
    const turn = ++latest.current;
    // A failed read keeps the number that is there.
    const [wallet, newLeads] = await Promise.all([
      db.credits.wallet(orgId).catch(() => undefined),
      db.leadJobs.countNewLeads(orgId).catch(() => undefined),
    ]);
    if (turn !== latest.current) return;
    setState((last) => {
      const before = last.orgId === orgId ? last.figures : NONE;
      return {orgId, figures: {
        wallet: wallet === undefined ? before.wallet : wallet,
        newLeads: newLeads ?? before.newLeads,
      }};
    });
  }, [orgId]);

  useEffect(() => {
    void load();
  }, [load, changed]);

  useEffect(() => {
    const again = () => void load();
    const timer = setInterval(again, REFRESH_MS);
    window.addEventListener('focus', again);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', again);
    };
  }, [load]);

  // Never another workspace's numbers while this one's are on the way.
  return state.orgId === orgId ? state.figures : NONE;
}
