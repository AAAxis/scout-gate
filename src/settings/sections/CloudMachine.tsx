// The workspace's cloud machine: the Windows machine Scout Web runs its
// searches, automations and schedules on, or this computer instead. The same
// setting as the website's Settings > Hardware (/api/runners/mode).
import {useCallback, useEffect, useState} from 'react';
import {Cloud, Monitor} from 'lucide-react';
import {ConnectedComputers} from './ConnectedComputers';
import {native} from '../../native';
import {useOrg} from '../../org';
import {supabase} from '../../supabase';

type Mode = 'shared' | 'dedicated' | 'desktop';
type State = {
  mode: Mode;
  runner: {state: 'pending' | 'running' | 'error'; error: string | null} | null;
  canChange: boolean;
};

const OPTIONS: Array<{mode: Mode; title: string; body: string; icon: typeof Cloud}> = [
  {mode: 'shared', title: 'Scout cloud', body: 'A Windows machine in the cloud, around the clock. Nothing to keep open.', icon: Cloud},
  {mode: 'desktop', title: 'My computer', body: 'This app runs the jobs while it’s open.', icon: Monitor},
];

function status(state: State | null): {text: string; dot: string} {
  if (!state) return {text: 'Checking…', dot: ''};
  if (state.mode === 'desktop') return {text: 'Off, using your computer', dot: ''};
  if (state.runner?.state === 'running') return {text: 'Reported running · presence unconfirmed', dot: ''};
  if (state.runner?.state === 'error') return {text: 'Problem', dot: 'error'};
  return {text: 'Starting…', dot: 'booting'};
}

async function api(method: 'GET' | 'POST', body?: unknown) {
  const token = (await supabase?.auth.getSession())?.data.session?.access_token;
  if (!native?.runnerApi || !token) {
    return {ok: false, status: 401, body: {message: 'Sign in first.'}};
  }
  return native.runnerApi({method, token, body});
}

export function useCloudMachine() {
  const {orgId} = useOrg();
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await api('GET');
    if (res.ok) {
      setState(res.body);
      setError(null);
    } else {
      setError(res.body?.message || 'Could not check the cloud machine.');
    }
  }, []);

  useEffect(() => {
    setState(null);
    void load();
    const poll = setInterval(() => void load(), 30000);
    return () => clearInterval(poll);
  }, [load, orgId]);

  const choose = async (mode: Mode) => {
    if (!state || state.mode === mode) return;
    setBusy(true);
    const res = await api('POST', {mode});
    if (res.ok) {
      setState(res.body);
      setError(null);
    } else {
      setError(res.body?.message || 'Could not change it.');
    }
    setBusy(false);
  };

  return {state, busy, error, choose, now: status(state)};
}

export function CloudMachine({machine}: {machine: ReturnType<typeof useCloudMachine>}) {
  const {state, busy, error, choose, now} = machine;
  const {orgId} = useOrg();
  return (
    <section className="cloud-machine">
      <div className="cloud-machine-head">
        <h2>Windows Worker</h2>
        <span><span className={`phone-dot ${now.dot}`} /> {now.text}</span>
      </div>
      <p>Where your lead searches, automations and schedules run.</p>
      <div className="cloud-machine-options" role="radiogroup" aria-label="Where your jobs run">
        {OPTIONS.map(({mode, title, body, icon: Icon}) => (
          <button
            aria-checked={state?.mode === mode}
            className={state?.mode === mode ? 'active' : undefined}
            disabled={!state?.canChange || busy}
            key={mode}
            onClick={() => void choose(mode)}
            role="radio"
            type="button"
          >
            <strong><Icon size={16} /> {title}</strong>
            <span>{body}</span>
          </button>
        ))}
      </div>
      {state?.runner?.state === 'error' && <p className="form-error">{state.runner.error || 'The machine reported a problem.'}</p>}
      {state && !state.canChange && <p>Only owners and admins can change this.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <ConnectedComputers orgId={orgId} />
    </section>
  );
}
