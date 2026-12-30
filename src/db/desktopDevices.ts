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
      .in('platform', ['macOS', 'Windows', 'Linux'])
      .order('last_seen_at', {ascending: false})
      .limit(20);
  raise(error, 'desktopDevices.list');
  return (data || []) as unknown as DesktopDevice[];
}
