export type WorkerSeat = { state: string; error: string | null; last_seen_at: string | null };

/** A seat heartbeat is worker presence, never evidence of an executing job. */
export function windowsWorkerStatus(mode: string | null, seat: WorkerSeat | null, now: number): string {
  if (mode === "desktop") return "Off · jobs are assigned to the desktop app";
  if (!mode) return "Worker configuration unavailable";
  if (!seat) return "No cloud worker assigned";
  if (seat.state === "error") return `Reported problem: ${seat.error || "Unknown error"}`;
  if (seat.state === "pending") return "Setup pending";
  if (seat.state !== "running") return "Unknown worker state";
  const seen = seat.last_seen_at ? Date.parse(seat.last_seen_at) : NaN;
  return Number.isFinite(seen) && seen <= now && now - seen < 120000
    ? "Online · recent worker heartbeat"
    : "Previously running · current presence unconfirmed";
}
