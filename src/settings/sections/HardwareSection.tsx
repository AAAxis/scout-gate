import {useEffect, useState} from 'react';
import {Monitor, Smartphone} from 'lucide-react';
import {hardwareSummary} from '../../lib/hardwareSummary';
import {native} from '../../native';
import {useOrg} from '../../org';
import {EnvironmentSetup} from './EnvironmentSetup';
import {ConnectedComputers} from './ConnectedComputers';
import {phonesApi as api} from '../../lib/phonesApi';

type Phone = {id: string; name: string; android: string; state: 'ready' | 'booting' | 'offline' | 'error'; privateIp?: string | null};
const stateLabel: Record<Phone['state'], string> = {ready: 'Ready', booting: 'Starting…', offline: 'Offline', error: 'Failed'};

export function HardwareSection() {
  const {orgId} = useOrg();
  const [device, setDevice] = useState<{name: string; platform: string} | null>(null);
  const [phones, setPhones] = useState<Phone[] | null>(null);
  const [limit, setLimit] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    void native?.deviceInfo?.().then((info) => { if (!stopped) setDevice(info); }).catch(() => undefined);
    return () => { stopped = true; };
  }, []);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const res = await api('GET');
        if (stopped) return;
        const out = res.body;
        if (!res.ok || !Array.isArray(out?.phones) || !Number.isFinite(out.limit)) {
          throw new Error(out?.message || 'Phone inventory unavailable.');
        }
        setPhones(out.phones);
        setLimit(out.limit);
        setLoadError(null);
      } catch (error) {
        if (!stopped) setLoadError(error instanceof Error ? error.message : 'Phone inventory unavailable.');
      } finally {
        if (!stopped) timer = setTimeout(() => void load(), 8000);
      }
    }
    setPhones(null);
    setLoadError(null);
    void load();
    return () => { stopped = true; clearTimeout(timer); };
  }, [orgId]);

  const {summary} = hardwareSummary(phones?.length ?? null, limit, !!loadError);
  return (
    <section className="hardware">
      <div className="hardware-head"><span>{summary}</span></div>
      <div className="hardware-grid" aria-label="Hardware devices">
        {orgId && <EnvironmentSetup key={orgId} orgId={orgId} hardware />}
        <section className="hardware-card" aria-label="Cloud Phone">
          <span className="hardware-icon"><Smartphone size={20} /></span>
          <h2>Cloud Phone</h2>
          <p className="hardware-caption">Deploy cloud phones from Extensions.</p>
          {phones === null ? <p className="hardware-detail">{loadError || 'Checking phones…'}</p> :
            phones.length === 0 ? <p className="hardware-detail">No cloud phone deployed.</p> :
            phones.map((phone) => (
              <div className="hardware-phone" key={phone.id}>
                <strong>{phone.name}</strong>
                <small><span className={`phone-dot ${phone.state}`} />Android {phone.android} · {stateLabel[phone.state]}{loadError ? ' (last known)' : ''}</small>
                <span className="hardware-caption">Private IP {phone.privateIp ?? 'Unavailable'}</span>
              </div>
            ))}
        </section>
        <section className="hardware-card" aria-label="This machine">
          <span className="hardware-icon machine"><Monitor size={20} /></span>
          <div>
            <h2>This machine</h2>
            <p className="hardware-detail">{device ? `${device.name} · ${device.platform}` : 'Device details unavailable'}</p>
          </div>
        </section>
      </div>
      <ConnectedComputers orgId={orgId} />
      {loadError && phones !== null && <p className="form-error" role="alert">{loadError}</p>}
    </section>
  );
}
