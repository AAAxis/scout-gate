import {describe, expect, it} from 'vitest';
import {createRequire} from 'node:module';
import {EventEmitter} from 'node:events';
import {createNotificationLedger, notificationPreferenceKey} from './desktopNotifications';
const require = createRequire(import.meta.url);
const {createDesktopNotifications} = require('../../electron/desktop-notifications.cjs');

describe('desktop notification delivery', () => {
  const row = {id: 'n1', kind: 'automation_run', title: 'Finished', body: 'Done',
    run_id: 'run1', created_at: '2026-12-15T12:00:01.000Z'};
  it('does not replay history and deduplicates by run or row', () => {
    const accept = createNotificationLedger('2026-12-15T12:00:00.000Z');
    expect(accept({...row, created_at: '2026-12-15T12:00:00.000Z'})).toBe(false);
    expect(accept(row)).toBe(true);
    expect(accept({...row, id: 'n2'})).toBe(false);
    expect(accept({...row, id: 'n3', run_id: undefined})).toBe(true);
    expect(accept({...row, id: 'n3', run_id: undefined})).toBe(false);
    expect(accept({...row, kind: 'unknown', run_id: 'new'})).toBe(false);
  });
  it('compares instants across timezone formats and rejects invalid dates', () => {
    const accept = createNotificationLedger('2026-12-15T12:00:00.000Z');
    expect(accept({...row, created_at: '2026-12-15T13:00:00+02:00'})).toBe(false);
    expect(accept({...row, created_at: 'invalid'})).toBe(false);
    expect(accept({...row, created_at: '2026-12-15T07:00:01-05:00'})).toBe(true);
  });
  it('separates account and workspace preferences', () => {
    expect(notificationPreferenceKey('u1', 'o1')).not.toBe(notificationPreferenceKey('u2', 'o1'));
    expect(notificationPreferenceKey('u1', 'o1')).not.toBe(notificationPreferenceKey('u1', 'o2'));
  });
  function fixture() {
    const banners: FakeNotification[] = [];
    const clicks: unknown[] = [];
    let focused = false;
    class FakeNotification extends EventEmitter {
      closed = false;
      static isSupported() { return true; }
      constructor(public options: unknown) { super(); banners.push(this); }
      show() {}
      close() { this.closed = true; this.emit('close'); }
    }
    const win = {isDestroyed: () => false, isFocused: () => focused,
      isMinimized: () => false, show() {}, focus() {},
      webContents: {send: (...args: unknown[]) => clicks.push(args)}};
    const delivery = createDesktopNotifications({Notification: FakeNotification, getWindow: () => win});
    const payload = {scope: 'scope1', id: 'n1', title: 'Finished', body: 'Done', automationId: 'a1'};
    return {delivery, payload, banners, clicks, focus: () => { focused = true; }};
  }
  it('rejects unconfigured, wrong-scope and malformed requests', () => {
    const {delivery, payload, banners} = fixture();
    expect(delivery.show(payload)).toBe(false);
    delivery.setScope('scope1');
    expect(delivery.show({...payload, scope: 'other'})).toBe(false);
    expect(delivery.show({...payload, title: {url: 'https://evil.test'}})).toBe(false);
    expect(banners).toHaveLength(0);
  });
  it('deduplicates and safely targets history without opening URLs', () => {
    const {delivery, payload, banners, clicks} = fixture();
    delivery.setScope('scope1');
    expect(delivery.show(payload)).toBe(true);
    expect(delivery.show(payload)).toBe(false);
    banners[0].emit('click');
    expect(clicks).toEqual([['scout:notification-click', {scope: 'scope1', automationId: 'a1'}]]);
    delivery.setScope(null);
    expect(banners[0].closed).toBe(true);
    banners[0].emit('click');
    expect(clicks).toHaveLength(1);
  });
  it('suppresses focused banners without replaying them', () => {
    const {delivery, payload, banners, focus} = fixture();
    delivery.setScope('scope1');
    focus();
    expect(delivery.show(payload)).toBe(false);
    expect(delivery.show(payload)).toBe(false);
    expect(banners).toHaveLength(0);
  });
});
