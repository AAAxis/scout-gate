// What the website's pages change in the menu: credits left, leads not archived
// yet, and whether New chat has built anything for My Library. Read again when `changed` does, when the
// window comes to the front, and every minute, like the recent chats.
import {useCallback, useEffect, useRef, useState} from 'react';
import * as db from '../db';
import type {Wallet} from '../db/credits';

const REFRESH_MS = 60_000;

export type SidebarFigures = {wallet: Wallet | null; newLeads: number; /** There is something in My Library. */ made: boolean};
const NONE: SidebarFigures = {wallet: null, newLeads: 0, made: false};

export function useSidebarFigures(orgId: string | null, changed: unknown): SidebarFigures {
  const [state, setState] = useState<{orgId: string | null; figures: SidebarFigures}>({orgId: null, figures: NONE});
  const latest = useRef(0);

  const load = useCallback(async () => {
    if (!orgId) return;
    const turn = ++latest.current;
    // A failed read keeps the number that is there.
    const [wallet, newLeads, made] = await Promise.all([
      db.credits.wallet(orgId).catch(() => undefined),
      db.leadJobs.countNewLeads(orgId).catch(() => undefined),
      db.made.hasAny(orgId).catch(() => undefined),
    ]);
    if (turn !== latest.current) return;
    setState((last) => {
      const before = last.orgId === orgId ? last.figures : NONE;
      return {orgId, figures: {
        wallet: wallet === undefined ? before.wallet : wallet,
        newLeads: newLeads ?? before.newLeads,
        made: made ?? before.made,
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
