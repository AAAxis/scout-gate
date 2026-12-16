// Every computer running this app for the workspace, and when it last checked
// in. The same list as on the website's Settings > Hardware.
import {useEffect, useState} from 'react';
import * as db from '../../db';
import type {DesktopDevice} from '../../db/desktopDevices';
import {ago} from '../../lib/relativeTime';

// The app checks in every minute (useDesktopHeartbeat).
const ONLINE_MS = 2 * 60 * 1000;
export const isOnline = (device: Pick<DesktopDevice, 'last_seen_at' | 'signed_out_at'>, now = Date.now()) =>
  !device.signed_out_at && now - new Date(device.last_seen_at).getTime() < ONLINE_MS;

export function ConnectedComputers({orgId}: {orgId: string | null}) {
  const [devices, setDevices] = useState<DesktopDevice[]>([]);

  useEffect(() => {
    setDevices([]);
    if (!orgId) return undefined;
    let gone = false;
    const load = () => void db.desktopDevices.list(orgId).then((list) => !gone && setDevices(list), () => undefined);
    load();
    const poll = setInterval(load, 30_000);
    return () => {
      gone = true;
      clearInterval(poll);
    };
  }, [orgId]);

  if (!devices.length) return null;
  return (
    <div className="computers">
      <h3>Connected devices</h3>
      <table>
        <thead><tr><th>Device</th><th>IP address</th><th>App</th><th>Status</th></tr></thead>
        <tbody>
          {devices.map((device) => {
            const on = isOnline(device);
            return (
              <tr key={device.id}>
                <td>{device.name || 'Device'}{device.platform ? ` · ${device.platform}` : ''}</td>
                <td>{device.ip || '—'}</td>
                <td>{device.app_version ? `v${device.app_version}` : '—'}</td>
                <td><span className={`phone-dot ${on ? 'ready' : ''}`} /> {on ? 'Online' :
                  device.signed_out_at ? `Signed out ${ago(device.signed_out_at)}` : `Last seen ${ago(device.last_seen_at)}`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
