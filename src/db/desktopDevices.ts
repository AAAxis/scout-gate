// Desktop devices: "this computer is open and signed in", for the website's
// Integrations card (connected devices, their public IP, last seen).
//
// Both calls are SECURITY DEFINER RPCs; nothing on the client writes the
// desktop_devices table. The server records the device against the caller's
// active workspace and reads the IP from the request headers, so the app never
// sends one. Schema: supabase/migrations/20261207040000_desktop_devices.sql.
import {optionalClient, raise} from './client';

export type DeviceInfo = {deviceId: string; name: string; platform: string; version: string};

// Returns the workspace id the heartbeat was recorded against.
export async function heartbeat(device: DeviceInfo): Promise<string | null> {
  const client = optionalClient();
  if (!client) {
    return null;
  }
  const {data, error} = await client.rpc('desktop_heartbeat', {
    p_device_id: device.deviceId,
    p_name: device.name,
    p_platform: device.platform,
    p_version: device.version,
  });
  raise(error, 'desktopDevices.heartbeat');
  return (data as string | null) ?? null;
}

export async function signedOut(deviceId: string): Promise<void> {
  const client = optionalClient();
  if (!client) {
    return;
  }
  const {error} = await client.rpc('desktop_signed_out', {p_device_id: deviceId});
  raise(error, 'desktopDevices.signedOut');
}

export type DesktopDevice = {
  id: string; name: string | null; platform: string | null; app_version: string | null;
  ip: string | null; last_seen_at: string; signed_out_at: string | null;
};

export async function list(orgId: string): Promise<DesktopDevice[]> {
  const client = optionalClient();
  if (!client) {
    return [];
  }
  const {data, error} = await client
      // Not in the generated types yet.
      .from('desktop_devices' as never)
      .select('id,name,platform,app_version,ip,last_seen_at,signed_out_at')
      .eq('org_id', orgId)
      .order('last_seen_at', {ascending: false})
      .limit(20);
  raise(error, 'desktopDevices.list');
  return (data || []) as unknown as DesktopDevice[];
}

export type DevicePair = {id: string; token: string; expiresAt: string};
export type DevicePairStatus = 'waiting' | 'connected' | 'expired';

export async function beginPair(device: DeviceInfo, expectedOrg: string): Promise<DevicePair> {
  const client = optionalClient();
  if (!client || await heartbeat(device) !== expectedOrg) throw new Error('Open the same workspace before pairing.');
  // The pairing RPC is newer than the launcher's generated database types.
  const {data, error} = await client.rpc('scout_begin_device_pair' as never, {p_device_id: device.deviceId} as never);
  raise(error, 'desktopDevices.beginPair');
  const result = data as DevicePair | null;
  if (!result?.id || !/^[a-f0-9]{64}$/.test(result.token) || !Number.isFinite(Date.parse(result.expiresAt))) {
    throw new Error('The pairing code was unavailable.');
  }
  return result;
}

export async function pairStatus(id: string): Promise<DevicePairStatus> {
  const client = optionalClient();
  if (!client) return 'expired';
  const {data, error} = await client.rpc('scout_device_pair_status' as never, {p_pairing: id} as never);
  raise(error, 'desktopDevices.pairStatus');
  return data === 'connected' || data === 'waiting' ? data : 'expired';
}

export async function cancelPair(id: string): Promise<void> {
  const client = optionalClient();
  if (client) await client.rpc('scout_cancel_device_pair' as never, {p_pairing: id} as never);
}
