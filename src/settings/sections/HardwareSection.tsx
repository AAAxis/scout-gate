// Hardware inventory and provisioning. Agents control Android phones through ADB.
import {useCallback, useEffect, useState} from 'react';
import {ArrowLeft, Monitor, Plus, Smartphone, Trash2} from 'lucide-react';
import {hardwareSummary} from '../../lib/hardwareSummary';
import {CloudMachine, useCloudMachine} from './CloudMachine';
import {native} from '../../native';
import {useOrg} from '../../org';
import {EnvironmentSetup} from './EnvironmentSetup';
import {WindowsWorkerCard} from './WindowsWorkerCard';
import {ConnectedComputers} from './ConnectedComputers';
import {phonesApi as api} from '../../lib/phonesApi';

type Phone = {id: string; name: string; android: string; state: 'ready' | 'booting' | 'offline' | 'error'; error: string | null};

const STATE_LABEL: Record<Phone['state'], string> = {
  ready: 'Ready', booting: 'Starting…', offline: 'Offline', error: 'Failed',
};
export function HardwareSection() {
  const {orgId} = useOrg();
  const [device, setDevice] = useState<{name: string; platform: string} | null>(null);
  useEffect(() => {
    let stopped = false;
    void native?.deviceInfo?.().then((info) => { if (!stopped) setDevice(info); }).catch(() => undefined);
    return () => { stopped = true; };
  }, []);
  const [phones, setPhones] = useState<Phone[] | null>(null);
  const [limit, setLimit] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Hardware overview or cloud browser status.
  const [selected, setSelected] = useState<'machine' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [android, setAndroid] = useState('13');

  const load = useCallback(async () => {
    try {
      const res = await api('GET');
      const out = res.body;
      if (!res.ok) throw new Error(out?.message || 'Could not load your hardware.');
      if (!Array.isArray(out.phones) || !Number.isFinite(out.limit)) throw new Error('Could not load your hardware.');
      setPhones(out.phones);
      setLimit(out.limit);
      setLoadError(null);
    } catch (cause) {
      // Retain cached cards, but never treat an unavailable inventory as empty.
      setLoadError(cause instanceof Error ? cause.message : 'Could not load your hardware.');
    }
  }, []);

  useEffect(() => {
    void load();
    const poll = setInterval(() => void load(), 8000);
    return () => clearInterval(poll);
  }, [load]);


  const create = async () => {
    if (!canAddPhone || busy) return;
    setBusy('new'); setError(null);
    try {
      const res = await api('POST', '', {android});
      if (!res.ok) setError(res.body?.message || 'Could not deploy the phone.');
    } catch { setError('Could not deploy the phone. Check its status before trying again.'); }
    finally { setBusy(null); void load(); }
  };

  const remove = async (phone: Phone) => {
    if (busy || !window.confirm(`Delete ${phone.name}? Its apps and data are erased.`)) return;
    setBusy(phone.id);
    setError(null);
    try {
      const res = await api('DELETE', `/${phone.id}`);
      if (!res.ok) setError(res.body?.message || 'Could not delete the phone.');
    } catch {
      setError('Could not delete the phone. Check its status before trying again.');
    } finally {
      setBusy(null);
      void load();
    }
  };

  const {summary, canAddPhone} = hardwareSummary(phones?.length ?? null, limit, loadError !== null);
  const newButton = canAddPhone && (
    <span className="hardware-new">
      <select aria-label="Android version" onChange={(event) => setAndroid(event.target.value)} value={android}>
        {['13', '12', '11'].map((version) => <option key={version} value={version}>Android {version}</option>)}
      </select>
      <button className="primary" disabled={busy === 'new'} onClick={() => void create()} type="button">
        <Plus size={14} /> {busy === 'new' ? 'Deploying…' : 'Deploy'}
      </button>
    </span>
  );

  if (selected !== 'machine') {
    return (
      <section className="hardware">
        <div className="hardware-head"><span>{summary}</span></div>
        <div className="hardware-grid" aria-label="Hardware devices">
          {orgId && <EnvironmentSetup key={`environment:${orgId}`} orgId={orgId} hardware />}
          <section className="hardware-card" aria-label="Android phone">
            <span className="hardware-icon"><Smartphone size={20} /></span>
            <h2>Android phone</h2>
            <p className="hardware-detail">Agents use these phones through ADB.</p>
            {phones === null ? <p className="hardware-detail">{loadError ? 'Phone inventory unavailable' : 'Checking phones…'}</p> : phones.length === 0 ? <p className="hardware-detail">No Android phone deployed.</p> : phones.map((p) => (
              <div className="hardware-phone" key={p.id}>
                <strong>{p.name}</strong>
                <small><span className={`phone-dot ${p.state}`} />Android {p.android} · {STATE_LABEL[p.state]}{loadError ? ' (last known)' : ''}</small>
                <button className="danger ghost" disabled={busy !== null} onClick={() => void remove(p)} type="button" aria-label={`Delete ${p.name}`}>
                  <Trash2 size={14} /> {busy === p.id ? 'Deleting…' : 'Delete'}
                </button>
              </div>
            ))}
            {newButton}
            {!canAddPhone && phones?.length === 0 && <button className="primary" disabled title={loadError ? 'Inventory must be available before deploying.' : 'No phone capacity is included in this workspace’s current quota.'}>Deploy</button>}
          </section>
          <section className="hardware-card" aria-label="This machine">
            <span className="hardware-icon machine"><Monitor size={20} /></span>
            <div>
              <h2>This machine</h2>
              <p className="hardware-detail">{device ? `${device.name} · ${device.platform}` : 'Device details unavailable'}</p>
              <p className="hardware-detail">Current desktop app session</p>
              <p className="hardware-caption">Device details come from this app’s native host. App presence does not mean a task is running.</p>
            </div>
          </section>
          {orgId && <WindowsWorkerCard key={`worker:${orgId}`} orgId={orgId} onOpen={() => setSelected('machine')} className="hardware-card" />}
        </div>
        <ConnectedComputers orgId={orgId} />
        {(loadError || error) && <p className="form-error" role="alert">{loadError || error}</p>}
      </section>
    );
  }

  return (
    <section className="hardware">
      <button className="ghost hardware-back" onClick={() => setSelected(null)} type="button">
        <ArrowLeft size={15} /> All hardware
      </button>
      {(loadError || error) && <p className="form-error" role="alert">{loadError || error}</p>}
      {selected === 'machine' && <HardwareWorkerControls />}
    </section>
  );
}

// Keep the legacy runner endpoint (which may assign a seat) out of the overview.
function HardwareWorkerControls() {
  const machine = useCloudMachine();
  return <CloudMachine machine={machine} />;
}
