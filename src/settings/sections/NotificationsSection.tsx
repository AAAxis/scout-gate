import {useState} from 'react';
import {native} from '../../native';
import {useOrg} from '../../org';
import {
  DESKTOP_NOTIFICATION_CHANGE, desktopNotificationsEnabled, notificationPreferenceKey,
} from '../../lib/desktopNotifications';
import {SettingsGroup, SettingsRow} from '../rows';

export function NotificationsSection() {
  const {userId, orgId} = useOrg();
  const [enabled, setEnabled] = useState(() => Boolean(userId && orgId &&
    desktopNotificationsEnabled(userId, orgId)));
  const [error, setError] = useState('');
  function change(value: boolean) {
    if (!userId || !orgId) return;
    try {
      localStorage.setItem(notificationPreferenceKey(userId, orgId), String(value));
      setEnabled(value);
      setError('');
      window.dispatchEvent(new Event(DESKTOP_NOTIFICATION_CHANGE));
    } catch { setError('Could not save notification preferences on this device.'); }
  }
  return <SettingsGroup title="Desktop notifications">
    <SettingsRow label="Workspace automation notifications"
      description="Show OS banners for new automation notifications from this workspace, including cloud runs and other devices. Applies to this account and workspace on this device only. Scout Web must be running with its window open; banners are suppressed while focused. Existing inbox items are not replayed. Enable Scout Web notifications in your OS settings if banners are blocked.">
      <input type="checkbox" aria-label="Workspace automation notifications"
        checked={enabled} disabled={!native?.setNotificationScope || !userId || !orgId}
        onChange={(event) => change(event.target.checked)} />
    </SettingsRow>
    {!native?.setNotificationScope && <p>Desktop notifications require the Scout Web desktop app.</p>}
    {error && <p role="alert">{error}</p>}
  </SettingsGroup>;
}
