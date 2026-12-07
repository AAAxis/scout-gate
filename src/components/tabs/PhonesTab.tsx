// Cloud Android phones: Redroid phones on Scout Web's phone hosts. Create and
// delete them, and Connect: a loopback ADB tunnel (electron/phones.cjs), so
// `adb connect 127.0.0.1:<port>` reaches the phone without any ADB port being
// open on the internet. The list and tickets come from scoutweb.one's
// /api/phones, called through main with this session's token.
import {useCallback, useEffect, useRef, useState} from 'react';
import {Copy, Plug, Smartphone, Trash2, Unplug} from 'lucide-react';
import {EmptyState} from '../ui/EmptyState';
import {native} from '../../native';
import {supabase} from '../../supabase';

type Phone = {id: string; name: string; android: string; state: 'ready' | 'booting' | 'offline' | 'error'; error: string | null};

const STATE_LABEL: Record<Phone['state'], string> = {
  ready: 'Ready', booting: 'Starting…', offline: 'Offline', error: 'Failed',
};
// Tickets last 5 minutes; refresh well before, so adb can reconnect any time.
const TICKET_REFRESH_MS = 3 * 60 * 1000;

async function api(method: 'GET' | 'POST' | 'DELETE', path = '', body?: unknown) {
  const token = (await supabase?.auth.getSession())?.data.session?.access_token;
  if (!native?.phonesApi || !token) {
    return {ok: false, status: 401, body: {message: 'Sign in first.'}};
  }
  return native.phonesApi({method, path, token, body});
}

export function PhonesTab() {
  const [phones, setPhones] = useState<Phone[] | null>(null);
  const [limit, setLimit] = useState(0);
  const [tunnels, setTunnels] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const tunnelsRef = useRef(tunnels);
  tunnelsRef.current = tunnels;

  const load = useCallback(async () => {
    const res = await api('GET');
    if (!res.ok) {
      setError(res.body?.message || 'Could not load phones.');
      setPhones((list) => list ?? []);
      return;
    }
    setError(null);
    setPhones(res.body.phones);
    setLimit(res.body.limit);
  }, []);

  useEffect(() => {
    void load();
    void native?.phoneTunnels?.().then(setTunnels);
    const poll = setInterval(() => void load(), 8000);
    return () => clearInterval(poll);
  }, [load]);

  // Keep every open tunnel's ticket fresh.
  useEffect(() => {
    const refresh = setInterval(() => {
      for (const id of Object.keys(tunnelsRef.current)) {
        void api('POST', `/${id}/ticket`).then((res) => {
          if (res.ok) void native?.openPhoneTunnel?.(id, res.body.url);
        });
      }
    }, TICKET_REFRESH_MS);
    return () => clearInterval(refresh);
  }, []);

  const create = async () => {
    setBusy('new');
    const res = await api('POST', '', {android: '13'});
    if (!res.ok) setError(res.body?.message || 'Could not create the phone.');
    setBusy(null);
    void load();
  };

  const connect = async (phone: Phone) => {
    setBusy(phone.id);
    const res = await api('POST', `/${phone.id}/ticket`);
    if (res.ok && native?.openPhoneTunnel) {
      const out = await native.openPhoneTunnel(phone.id, res.body.url);
      if (out.ok) setTunnels((t) => ({...t, [phone.id]: out.port}));
      else setError(out.error);
    } else {
      setError(res.body?.message || 'Could not connect.');
    }
    setBusy(null);
  };

  const disconnect = async (phone: Phone) => {
    await native?.closePhoneTunnel?.(phone.id);
    setTunnels(({[phone.id]: _gone, ...rest}) => rest);
  };

  const remove = async (phone: Phone) => {
    if (!window.confirm(`Delete ${phone.name}? Its apps and data are erased.`)) return;
    setBusy(phone.id);
    await disconnect(phone);
    const res = await api('DELETE', `/${phone.id}`);
    if (!res.ok) setError(res.body?.message || 'Could not delete it.');
    setBusy(null);
    void load();
  };

  const copy = (text: string) => {
    void navigator.clipboard.writeText(text);
    setCopied(text);
    setTimeout(() => setCopied(null), 1500);
  };

  const full = phones !== null && phones.length >= limit;
  return (
    <section className="extensions-tab">
      <section className="integration-bar">
        <span>Cloud Android phones</span>
        <div className="integration-bar-side">
          <span className="integration-bar-count">
            {limit === 0 ? 'Comes with a paid plan' : `${phones?.length ?? 0} of ${limit} on your plan`}
          </span>
          {limit > 0 && (
            <button className="primary" disabled={busy === 'new' || full} onClick={() => void create()} type="button">
              <Smartphone size={15} /> {busy === 'new' ? 'Creating…' : 'New phone'}
            </button>
          )}
        </div>
      </section>
      {error && <p className="form-error" role="alert">{error}</p>}
      {phones && phones.length === 0 ? (
        <EmptyState
          icon={<Smartphone size={22} />}
          title="No phones yet"
          body="Create an Android phone in the cloud, then Connect to use it with adb, scrcpy or Appium from this computer."
        />
      ) : (
        <div className="integration-grid">
          {(phones ?? []).map((phone) => {
            const port = tunnels[phone.id];
            const command = port ? `adb connect 127.0.0.1:${port}` : '';
            return (
              <article className="integration-card" key={phone.id}>
                <div className="integration-card-head">
                  <Smartphone size={18} />
                  <strong>{phone.name}</strong>
                  <span className="integration-card-meta">Android {phone.android} · {STATE_LABEL[phone.state]}</span>
                </div>
                {port ? (
                  <div className="integration-card-key">
                    <code>{command}</code>
                    <button className="ghost" onClick={() => copy(command)} type="button">
                      <Copy size={14} /> {copied === command ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                ) : phone.error ? <p className="form-error">{phone.error}</p> : null}
                <div className="integration-card-actions">
                  {port ? (
                    <button className="ghost" onClick={() => void disconnect(phone)} type="button"><Unplug size={14} /> Disconnect</button>
                  ) : (
                    <button className="primary" disabled={phone.state !== 'ready' || busy === phone.id} onClick={() => void connect(phone)} type="button">
                      <Plug size={14} /> {busy === phone.id ? 'Connecting…' : 'Connect'}
                    </button>
                  )}
                  <button className="danger ghost" disabled={busy === phone.id} onClick={() => void remove(phone)} type="button"><Trash2 size={14} /> Delete</button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
