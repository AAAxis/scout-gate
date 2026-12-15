// No auth, URLs or filesystem capabilities: presentation only.
function createDesktopNotifications({Notification, getWindow}) {
  let scope = null;
  const active = new Set();
  const seen = new Set();
  function setScope(next) {
    if (next !== null && (typeof next !== 'string' || next.length > 100)) return false;
    scope = next;
    for (const notification of active) notification.close();
    active.clear();
    seen.clear();
    return Notification.isSupported();
  }
  function show(payload) {
    if (!payload || !scope || payload.scope !== scope || !Notification.isSupported()) return false;
    const {id, title, body, automationId} = payload;
    if (typeof id !== 'string' || !id || id.length > 200 ||
        typeof title !== 'string' || typeof body !== 'string' ||
        (automationId !== null && (typeof automationId !== 'string' || automationId.length > 200))) return false;
    if (seen.has(id)) return false;
    seen.add(id);
    const win = getWindow();
    if (!win || win.isDestroyed() || win.isFocused()) return false;
    const generation = scope;
    const notification = new Notification({title: title.slice(0, 200), body: body.slice(0, 2000)});
    active.add(notification);
    notification.on('close', () => active.delete(notification));
    notification.on('failed', () => active.delete(notification));
    notification.on('click', () => {
      const current = getWindow();
      if (scope !== generation || !current || current.isDestroyed()) return;
      if (current.isMinimized()) current.restore();
      current.show();
      current.focus();
      current.webContents.send('scout:notification-click', {scope, automationId});
    });
    notification.show();
    return true;
  }
  return {setScope, show};
}
module.exports = {createDesktopNotifications};
