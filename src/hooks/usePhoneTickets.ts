// Keeps every open ADB tunnel's ticket fresh. Mounted by App, not by Settings >
// Hardware where a tunnel is opened: the tunnel is used with Settings closed.
import {useEffect} from 'react';
import {native} from '../native';
import {phonesApi} from '../lib/phonesApi';

// Tickets last 5 minutes; refresh well before, so adb can reconnect any time.
const TICKET_REFRESH_MS = 3 * 60 * 1000;

export async function refreshPhoneTickets() {
  for (const id of Object.keys((await native?.phoneTunnels?.()) ?? {})) {
    const res = await phonesApi('POST', `/${id}/ticket`);
    // Disconnected while the ticket was on its way: opening it would bring it back.
    if (res.ok && id in ((await native?.phoneTunnels?.()) ?? {})) await native?.openPhoneTunnel?.(id, res.body.url);
  }
}

export function usePhoneTickets() {
  useEffect(() => {
    const refresh = setInterval(() => void refreshPhoneTickets().catch(() => undefined), TICKET_REFRESH_MS);
    return () => clearInterval(refresh);
  }, []);
}
