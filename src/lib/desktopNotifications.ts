import type {ScoutNotification} from '../types';

export const DESKTOP_NOTIFICATION_CHANGE = 'scout:desktop-notification-preference';
export function notificationPreferenceKey(userId: string, orgId: string) {
  return `scout.desktopNotifications:${userId}:${orgId}`;
}
export function desktopNotificationsEnabled(userId: string, orgId: string): boolean {
  try { return localStorage.getItem(notificationPreferenceKey(userId, orgId)) === 'true'; }
  catch { return false; }
}

// One ledger per enabled session. Historical rows (including delayed local run
// flushes) never become banners, and duplicate rows for a run deliver only once.
export function createNotificationLedger(startedAt: string) {
  const seen = new Set<string>();
  const cutoff = Date.parse(startedAt);
  return (row: ScoutNotification): boolean => {
    const createdAt = Date.parse(row.created_at);
    if (!Number.isFinite(createdAt) || !Number.isFinite(cutoff) ||
        createdAt <= cutoff || row.kind !== 'automation_run') return false;
    const key = row.run_id ? `run:${row.run_id}` : `row:${row.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
}
