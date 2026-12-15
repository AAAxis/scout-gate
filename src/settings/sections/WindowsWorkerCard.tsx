
import { useEffect, useState } from "react";
import { Server } from "lucide-react";
import {supabase} from "../../supabase";
import { windowsWorkerStatus, type WorkerSeat } from "../../lib/windowsWorkerStatus";

/** Read existing RLS-scoped rows; legacy /api/runners/mode GET can provision a seat. */
export function WindowsWorkerCard({ orgId, onOpen, className }: { orgId: string; onOpen: () => void; className: string }) {
  const [status, setStatus] = useState("Checking worker status…");
  useEffect(() => {

    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        if (!supabase) throw new Error("Signed out");
        const [org, seat] = await Promise.all([
          supabase.from("organizations").select("runner_mode").eq("id", orgId).maybeSingle(),
          supabase.from("runner_assignments").select("state, error, last_seen_at").eq("org_id", orgId).maybeSingle(),
        ]);
        if (!stopped) setStatus(org.error || seat.error ? "Worker status unavailable" : windowsWorkerStatus(org.data?.runner_mode ?? null, seat.data as WorkerSeat | null, Date.now()));
      } catch { if (!stopped) setStatus("Worker status unavailable"); }
      finally { if (!stopped) timer = setTimeout(load, 15000); }
    }
    void load();
    return () => { stopped = true; clearTimeout(timer); };
  }, [orgId]);
  return <button type="button" onClick={onOpen} className={className} aria-label="Windows Worker settings">
    <span className="hardware-icon machine"><Server size={20} aria-hidden /></span>
    <span>
      <span className="hardware-title">Windows Worker</span>
      <span className="hardware-detail">Windows · Cloud runner</span>
      <span className="hardware-detail">{status}</span>
      <span className="hardware-caption">Separate from this machine. Worker presence does not mean a task is running.</span>
      <span className="hardware-detail">Open worker controls</span>
    </span>
  </button>;
}
