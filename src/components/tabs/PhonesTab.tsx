// Hardware: the workspace's cloud machine and its cloud Android phones
// (Redroid on Scout Web's phone hosts) as one grid of cards.
//
// Opening a card shows that one: where jobs run (CloudMachine.tsx), or the
// phone in a device frame with its live screen (click to tap; Back / Home /
// Recents beneath), and beside it Connect over ADB -- a loopback tunnel
// (electron/phones.cjs), so `adb connect 127.0.0.1:<port>` reaches the phone
// without any ADB port open on the internet -- and a box to type text.
// The list and tickets come from scoutweb.one's /api/phones, called through
// main with this session's token; the screen comes straight from the host
// with the same 5-minute ticket as the tunnel.
import {useCallback, useEffect, useRef, useState} from 'react';
import {ArrowLeft, Circle, Copy, Plug, Plus, Server, Smartphone, Square, Trash2, Unplug} from 'lucide-react';
import {CloudMachine, useCloudMachine} from './CloudMachine';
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

// The live screen, about a frame a second (sooner right after input).
function useLiveScreen(phoneId: string | null, enabled: boolean) {
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ticket = useRef<string | null>(null);
  const wake = useRef<() => void>(() => undefined);

  useEffect(() => {
    setSrc(null);
    setError(null);
    ticket.current = null;
    if (!phoneId || !enabled) return undefined;
    let alive = true;
    const renew = async () => {
      const res = await api('POST', `/${phoneId}/ticket`);
      if (res.ok) ticket.current = res.body.url;
      else setError(res.body?.message || 'Could not open the screen.');
    };
    const renewer = setInterval(() => void renew(), TICKET_REFRESH_MS);
    void (async () => {
      await renew();
      while (alive) {
        if (ticket.current && native?.phoneView) {
          const out = await native.phoneView({ticketUrl: ticket.current, action: 'screen'});
          if (!alive) break;
          if (out.ok && out.jpeg) {
            setSrc(`data:image/jpeg;base64,${out.jpeg}`);
            setError(null);
          } else if (!out.ok) {
            setError(out.error);
            if (out.status === 401) await renew();
          }
        }
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 700);
          wake.current = () => {
            clearTimeout(t);
            resolve();
          };
        });
      }
    })();
    return () => {
      alive = false;
      clearInterval(renewer);
      wake.current();
    };
  }, [phoneId, enabled]);

  const input = useCallback(async (body: unknown) => {
    if (!ticket.current || !native?.phoneView) return;
    await native.phoneView({ticketUrl: ticket.current, action: 'input', body});
    setTimeout(() => wake.current(), 150);
  }, []);

  return {src, error, input};
}

export function PhonesTab() {
  const machine = useCloudMachine();
  const [phones, setPhones] = useState<Phone[] | null>(null);
  const [limit, setLimit] = useState(0);
  // The open card: 'machine', a phone's id, or none (the grid).
  const [selected, setSelected] = useState<string | null>(null);
  const [tunnels, setTunnels] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [text, setText] = useState('');
  const [android, setAndroid] = useState('13');
  const tunnelsRef = useRef(tunnels);
  tunnelsRef.current = tunnels;

  const load = useCallback(async () => {
    const res = await api('GET');
    if (!res.ok) {
      setError(res.body?.message || 'Could not load your hardware.');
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

  const phone = phones?.find((p) => p.id === selected) ?? null;
  const screen = useLiveScreen(phone?.id ?? null, phone?.state === 'ready');
  const port = phone ? tunnels[phone.id] : undefined;
  const command = port ? `adb connect 127.0.0.1:${port}` : '';

  const create = async () => {
    setBusy('new');
    const res = await api('POST', '', {android});
    if (!res.ok) setError(res.body?.message || 'Could not add the hardware.');
    setBusy(null);
    void load();
  };

  const connect = async (target: Phone) => {
    setBusy(target.id);
    const res = await api('POST', `/${target.id}/ticket`);
    if (res.ok && native?.openPhoneTunnel) {
      const out = await native.openPhoneTunnel(target.id, res.body.url);
      if (out.ok) setTunnels((t) => ({...t, [target.id]: out.port}));
      else setError(out.error);
    } else {
      setError(res.body?.message || 'Could not connect.');
    }
    setBusy(null);
  };

  const disconnect = async (target: Phone) => {
    await native?.closePhoneTunnel?.(target.id);
    setTunnels(({[target.id]: _gone, ...rest}) => rest);
  };

  const remove = async (target: Phone) => {
    if (!window.confirm(`Delete ${target.name}? Its apps and data are erased.`)) return;
    setBusy(target.id);
    await disconnect(target);
    const res = await api('DELETE', `/${target.id}`);
    if (!res.ok) setError(res.body?.message || 'Could not delete it.');
    else setSelected(null);
    setBusy(null);
    void load();
  };

  const tap = (event: React.MouseEvent<HTMLImageElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    void screen.input({tap: [(event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height]});
  };

  const full = phones !== null && phones.length >= limit;
  const newButton = limit > 0 && (
    <span className="hardware-new">
      <select aria-label="Android version" onChange={(event) => setAndroid(event.target.value)} value={android}>
        {['13', '12', '11'].map((version) => <option key={version} value={version}>Android {version}</option>)}
      </select>
      <button className="primary" disabled={busy === 'new' || full} onClick={() => void create()} type="button">
        <Plus size={14} /> {busy === 'new' ? 'Adding…' : 'Add hardware'}
      </button>
    </span>
  );

  if (selected !== 'machine' && !phone) {
    return (
      <section className="hardware">
        <div className="hardware-head">
          {/* The cloud machine counts too: every plan has one. */}
          <span>{phones === null ? '…' : `${phones.length + 1} of ${limit + 1}`} hardware on your plan</span>
          {newButton}
        </div>
        <div className="hardware-grid">
          <button onClick={() => setSelected('machine')} type="button">
            <span className="hardware-icon machine"><Server size={20} /></span>
            <span>
              <strong>Cloud machine</strong>
              <small><span className={`phone-dot ${machine.now.dot}`} /> Windows · {machine.now.text}</small>
            </span>
          </button>
          {(phones ?? []).map((p) => (
            <button key={p.id} onClick={() => setSelected(p.id)} type="button">
              <span className="hardware-icon"><Smartphone size={20} /></span>
              <span>
                <strong>{p.name}</strong>
                <small>
                  <span className={`phone-dot ${p.state}${tunnels[p.id] ? ' linked' : ''}`} />
                  Android {p.android} · {STATE_LABEL[p.state]}{tunnels[p.id] ? ' · ADB on' : ''}
                </small>
              </span>
            </button>
          ))}
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
      </section>
    );
  }

  return (
    <section className="hardware">
      <button className="ghost hardware-back" onClick={() => setSelected(null)} type="button">
        <ArrowLeft size={15} /> All hardware
      </button>
      {error && <p className="form-error" role="alert">{error}</p>}
      {selected === 'machine' && <CloudMachine machine={machine} />}
      {phone && (
        <div className="phones-stage">
          <div className="device">
            <div className="device-screen">
              {screen.src
                ? <img alt={`${phone.name} screen`} draggable={false} onClick={tap} src={screen.src} />
                : <div className="device-wait">{phone.state === 'ready' ? 'Loading screen…' : STATE_LABEL[phone.state]}</div>}
            </div>
            <div className="device-nav">
              <button aria-label="Back" onClick={() => void screen.input({key: 'back'})} type="button"><ArrowLeft size={18} /></button>
              <button aria-label="Home" onClick={() => void screen.input({key: 'home'})} type="button"><Circle size={16} /></button>
              <button aria-label="Recent apps" onClick={() => void screen.input({key: 'recents'})} type="button"><Square size={15} /></button>
            </div>
          </div>

          <div className="phone-panel">
            <div>
              <h3>{phone.name}</h3>
              <div className="phone-panel-sub">
                <span className={`phone-dot ${phone.state}`} /> {STATE_LABEL[phone.state]} · Android {phone.android} · click the screen to tap
              </div>
            </div>

            <div className="phone-box">
              <p className="phone-box-title">Connect over ADB</p>
              <p className="phone-box-text">
                An encrypted tunnel from this computer. Works with adb, scrcpy, Appium and Android Studio. Nothing is exposed to the internet.
              </p>
              {port ? (
                <>
                  <div className="phone-cmd">
                    <code>{command}</code>
                    <button onClick={() => {
                      void navigator.clipboard.writeText(command);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1500);
                    }} type="button"><Copy size={12} /> {copied ? 'Copied' : 'Copy'}</button>
                  </div>
                  <div className="phone-actions" style={{marginTop: 10}}>
                    <button className="ghost" onClick={() => void disconnect(phone)} type="button"><Unplug size={14} /> Disconnect</button>
                  </div>
                </>
              ) : (
                <button className="primary" disabled={phone.state !== 'ready' || busy === phone.id} onClick={() => void connect(phone)} type="button">
                  <Plug size={14} /> {busy === phone.id ? 'Connecting…' : 'Connect'}
                </button>
              )}
            </div>

            <form className="phone-box" onSubmit={(event) => {
              event.preventDefault();
              if (text.trim()) void screen.input({text});
              setText('');
            }}>
              <p className="phone-box-title">Type text</p>
              <p className="phone-box-text">Tap a field on the screen first, then type here and press Enter.</p>
              <div className="phone-type">
                <input disabled={phone.state !== 'ready'} onChange={(event) => setText(event.target.value)} placeholder="Hello from Scout Web" value={text} />
                <button className="ghost" disabled={!text.trim()} type="submit">Send</button>
              </div>
            </form>

            {(screen.error || phone.error) && <p className="form-error">{screen.error || phone.error}</p>}

            <div className="phone-panel-foot">
              <button className="danger ghost" disabled={busy === phone.id} onClick={() => void remove(phone)} type="button"><Trash2 size={14} /> Delete phone</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
