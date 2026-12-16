import {useEffect, useRef, useState} from 'react';
import {Check, QrCode, X} from 'lucide-react';
import QRCode from 'qrcode';
import {beginPair, cancelPair, pairStatus, type DeviceInfo, type DevicePair, type DevicePairStatus} from '../../db/desktopDevices';

export function DevicePairing({device, orgId, onConnected}: {
  device: DeviceInfo; orgId: string; onConnected: () => void;
}) {
  const [pair, setPair] = useState<(DevicePair & {image: string; code: string}) | null>(null);
  const [status, setStatus] = useState<DevicePairStatus>('waiting');
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [copied, setCopied] = useState(false);
  const alive = useRef(true);
  const context = useRef({device, orgId});
  context.current = {device, orgId};
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const open = async () => {
    if (busy) return;
    setBusy(true);
    setIssue('');
    setCopied(false);
    setPair(null);
    let created: DevicePair | undefined;
    try {
      created = await beginPair(device, orgId);
      const code = `scout-device:v1:${created.token}`;
      const image = await QRCode.toDataURL(code, {width: 232, margin: 4, errorCorrectionLevel: 'M'});
      if (!alive.current || context.current.orgId !== orgId || context.current.device.deviceId !== device.deviceId) {
        await cancelPair(created.id);
        return;
      }
      setStatus('waiting');
      setPair({...created, code, image});
    } catch {
      if (created) void cancelPair(created.id).catch(() => {});
      if (alive.current) setIssue('Couldn’t create a pairing code. Confirm this desktop is signed in and try again.');
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  useEffect(() => {
    if (!pair) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try {
        const next = await pairStatus(pair.id);
        if (stopped) return;
        setStatus(next);
        if (next === 'connected') { onConnected(); return; }
        if (next === 'expired') return;
        setIssue('');
      } catch {
        if (stopped) return;
        setIssue('Scout couldn’t check the connection. Retrying…');
      }
      timer = setTimeout(() => void check(), 2500);
    };
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
      void cancelPair(pair.id).catch(() => {});
    };
  }, [pair, onConnected]);

  return <div className="device-pairing">
    {!pair && <button className="primary" type="button" onClick={() => void open()} disabled={busy}>
      <QrCode size={16} /> {busy ? 'Creating a code…' : 'Connect a device'}
    </button>}
    {pair && <section className="device-pairing-panel" aria-label="Connect an iPhone or iPad">
      <div className="device-pairing-head"><h2>Connect an iPhone or iPad</h2>
        <button type="button" className="ghost" aria-label="Close pairing" onClick={() => {setPair(null); setIssue('');}}><X size={17} /></button>
      </div>
      {status === 'waiting' && <>
        <p>In Scout on your iPhone or iPad, open Settings, tap Connect to desktop, and scan this code. Use the same Scout account and workspace on both devices.</p>
        <img src={pair.image} width="232" height="232" alt="Scout device pairing QR code" />
        <button type="button" className="ghost" onClick={() => void navigator.clipboard.writeText(pair.code)
          .then(() => setCopied(true), () => setIssue('Couldn’t copy the code. Try scanning the QR code.'))}>
          {copied ? 'Copied' : 'Copy pairing code'}
        </button>
        <p className="hardware-detail">This code expires after five minutes.</p>
      </>}
      {status === 'connected' && <p role="status"><Check size={17} /> Device connected</p>}
      {status === 'expired' && <><p role="status">This code has expired.</p>
        <button type="button" className="primary" onClick={() => void open()} disabled={busy}>Create a new code</button></>}
    </section>}
    {issue && <p className="form-error" role="alert">{issue}</p>}
  </div>;
}
