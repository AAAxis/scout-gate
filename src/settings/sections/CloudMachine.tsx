import {useCallback, useEffect, useState} from 'react';
import {ConnectedComputers} from './ConnectedComputers';
import {native} from '../../native';
import {useOrg} from '../../org';
import {supabase} from '../../supabase';

type State = {
  mode: string;
  runner: {state: 'pending' | 'running' | 'error'; error: string | null} | null;
};

function status(state: State | null): {text: string; dot: string} {
  if (!state) return {text: 'Checking…', dot: ''};
  if (state.mode === 'desktop') return {text: 'Cloud browser setup required', dot: ''};
  if (state.runner?.state === 'running') return {text: 'Reported running · presence unconfirmed', dot: ''};
  if (state.runner?.state === 'error') return {text: 'Problem', dot: 'error'};
  return {text: 'Starting…', dot: 'booting'};
}

async function readCloudStatus() {
  const token = (await supabase?.auth.getSession())?.data.session?.access_token;
  if (!native?.runnerApi || !token) {
    return {ok: false, status: 401, body: {message: 'Sign in first.'}};
  }
  return native.runnerApi({method: 'GET', token});
}

export function useCloudMachine() {
  const {orgId} = useOrg();
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await readCloudStatus();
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

  return {state, error, now: status(state)};
}

export function CloudMachine({machine}: {machine: ReturnType<typeof useCloudMachine>}) {
  const {state, error, now} = machine;
  const {orgId} = useOrg();
  return (
    <section className="cloud-machine">
      <div className="cloud-machine-head">
        <h2>Cloud browser</h2>
        <span><span className={`phone-dot ${now.dot}`} /> {now.text}</span>
      </div>
      <p>Scout runs browser automations in the cloud.</p>
      {state?.runner?.state === 'error' && <p className="form-error">{state.runner.error || 'The machine reported a problem.'}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <ConnectedComputers orgId={orgId} />
    </section>
  );
}
