import {useEffect, useRef, useState} from 'react';
import * as db from '../db';
import {native} from '../native';
import {useOrg} from '../org';
import {
  createNotificationLedger, DESKTOP_NOTIFICATION_CHANGE, desktopNotificationsEnabled,
  notificationPreferenceKey,
} from '../lib/desktopNotifications';

export function useDesktopNotifications(onOpen: (automationId: string) => void) {
  const {userId, orgId, ready} = useOrg();
  const open = useRef(onOpen);
  open.current = onOpen;
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const changed = () => setRevision((value) => value + 1);
    window.addEventListener(DESKTOP_NOTIFICATION_CHANGE, changed);
    const storageChanged = (event: StorageEvent) => {
      if (!event.key || (userId && orgId && event.key === notificationPreferenceKey(userId, orgId))) changed();
    };
    window.addEventListener('storage', storageChanged);
    return () => {
      window.removeEventListener(DESKTOP_NOTIFICATION_CHANGE, changed);
      window.removeEventListener('storage', storageChanged);
    };
  }, [userId, orgId]);
  useEffect(() => {
    if (!native?.setNotificationScope || !ready || !userId || !orgId ||
        !desktopNotificationsEnabled(userId, orgId)) return;
    // Unique generation, not just org id: a stale banner must not become valid
    // again after signing back into the same workspace.
    const scope = crypto.randomUUID();
    let stopped = false;
    let busy = false;
    const since = new Date().toISOString();
    const accept = createNotificationLedger(since);
    const unsubscribe = native.onDesktopNotificationClick((event) => {
      if (!stopped && event.scope === scope && event.automationId) open.current(event.automationId);
    });
    const configured = native.setNotificationScope(scope);
    async function poll() {
      if (busy || stopped) return;
      busy = true;
      try {
        await configured;
        let afterId = '';
        // Re-scan this enabled session so a concurrent insert with a smaller
        // random id is not lost. The ledger deduplicates successful deliveries.
        while (!stopped) {
          const rows = await db.notifications.deliveryPage(orgId!, since, afterId);
          if (stopped) return;
          for (const row of rows) {
            if (stopped) return;
            if (accept(row)) await native!.showDesktopNotification({
              scope, id: row.id, title: row.title, body: row.body,
              automationId: row.automation_id || null,
            });
          }
          if (rows.length < 100) break;
          afterId = rows[rows.length - 1].id;
        }
      } catch (error) {
        console.warn('Desktop notification delivery unavailable', error);
      } finally { busy = false; }
    }
    void poll();
    const timer = window.setInterval(() => void poll(), 15000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      unsubscribe();
      void native!.setNotificationScope(null);
    };
  }, [userId, orgId, ready, revision]);
}
