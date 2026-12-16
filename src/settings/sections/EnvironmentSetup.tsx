import { useEffect, useState } from "react";
import {native} from "../../native";
import {supabase} from "../../supabase";
import {setupAction,type EnvironmentView as State} from "../../lib/environmentPresentation";
const labels: Record<string,string> = {not_configured: "Environment setup is not configured yet.", not_started: "Set up your workspace environment.", provisioning: "Setup is pending. Status updates automatically; setup is never retried automatically.", ready: "Workspace environment was ready at the latest status check.", failed: "Setup failed. Contact support before retrying.", suspended: "Current environment health is unconfirmed. Status updates automatically; earlier readiness is not a live health guarantee."};
export function EnvironmentSetup({orgId, hardware = false}: {orgId: string; hardware?: boolean}) {
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirming,setConfirming]=useState(false);
  const action=setupAction(state);
  async function load(setup = false) {
    setConfirming(false);
    if(busy || (setup&&!action))return;
    setBusy(true);
    try {
      const result = await fetchEnvironment(orgId, setup);
      setState(result.state);
      setError(result.error);
    } catch { setState(null); setError("Environment unavailable. Status checks retry automatically; setup is not automatically resubmitted."); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function checkStatus() {
      try {
        const result = await fetchEnvironment(orgId, false, controller.signal);
        if (!controller.signal.aborted) { setState(result.state); setError(result.error); }
      } catch {
        if (!controller.signal.aborted) { setState(null); setError("Environment unavailable. Status checks retry automatically."); }
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(checkStatus, 15000);
      }
    }
    void checkStatus();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [orgId, busy]);
  // Feature visibility is server-driven; failures before an enabled response do not expose a setup CTA.
  if (!state?.enabled && !hardware) return null;
  return <section className="hardware-card hardware-environment" aria-label={hardware ? "OpenClaw Linux environment" : "Workspace environment"}>
    <h2>{hardware ? "OpenClaw · Linux" : "Workspace environment"}</h2>
    <p className="hardware-detail">{!state ? (error || "Checking environment…") : !state.enabled ? "Linux deployment is disabled on this server. An administrator must enable and configure the deployment service." : !state.eligible ? "An active paid workspace plan is required, including Starter." : labels[state.environment?.status ?? ""] ?? "Unknown environment status; setup is unavailable."}</p>
    {hardware && <p className="hardware-detail">Private IP {state?.environment?.status === "ready" && !error ? state.environment.privateIp ?? "Unavailable" : "Unavailable"}</p>}
    <p className="hardware-detail">Prompt execution and usage billing are not enabled.</p>
    {action==="retry" && <p className="hardware-detail">The existing request needs its secure setup handoff completed. Retry reuses that request; it does not create a new environment.</p>}
    <div className="hardware-actions">
      {action && !confirming && <button disabled={busy} onClick={() => setConfirming(true)} className="primary">{action==="retry"?"Retry setup":hardware?"Deploy":"Set up environment"}</button>}
      {hardware && !action && state?.environment?.status !== "ready" && <button disabled title="Deployment is unavailable until the server allows setup for this workspace." className="primary">Deploy</button>}
    </div>
    {confirming && action && <div className="hardware-detail" role="group" aria-label="Confirm environment setup">
      <p>{action==="retry"?"Retry the secure setup handoff for this existing workspace request?":"Queue setup for this paid workspace environment?"} This authorizes setup; prompt execution and usage billing remain disabled.</p>
      <div className="hardware-actions">
        <button disabled={busy} onClick={() => void load(true)} className="primary">{action==="retry"?"Confirm retry":"Confirm setup"}</button>
        <button disabled={busy} onClick={() => setConfirming(false)} className="ghost">Cancel</button>
      </div>
    </div>}
    {error && <p role="alert" className="form-error">{error}</p>}
  </section>;
}

async function fetchEnvironment(orgId: string, setup: boolean, signal?: AbortSignal): Promise<{state: State | null; error: string}> {
  if (signal?.aborted) throw new Error('Cancelled');
  const token = (await supabase?.auth.getSession())?.data.session?.access_token;
  if (!token || !native?.environmentApi) throw new Error('Sign in first.');
  const res = await native.environmentApi({method: setup ? 'POST' : 'GET', token, orgId});
  if (signal?.aborted) throw new Error('Cancelled');
  const body = res.body;
  return {state: res.ok && typeof body?.enabled === "boolean" ? body : null, error: res.ok ? "" : "Environment unavailable. Status checks retry automatically; setup is not automatically resubmitted."};
}
