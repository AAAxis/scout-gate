import {describe, expect, it} from 'vitest';
import {isOnline} from '../settings/sections/ConnectedComputers';
import {toCsv, toXlsx} from './dataset';
import {columnsFor, dataset} from './runData';

describe('automation results', () => {
  const run = (vars: Record<string, unknown>) =>
    ({id: 'r', started_at: '2026-12-14T10:00:00Z', status: 'success', profile_name: 'Dana', trigger: 'manual', vars});
  it('gives one row per item a run collected, ready for Excel and CSV', () => {
    const {rows, keys} = dataset([run({items: JSON.stringify([{name: 'Ana, Ltd', price: 5}, {name: 'דנה', price: 7}])})]);
    expect(keys).toEqual(['name', 'price']);
    expect(toCsv(rows, columnsFor(keys)).split('\r\n')).toEqual([
      '\uFEFFRun started,Agent,Run status,name,price',
      '2026-12-14 10:00:00,Dana,success,"Ana, Ltd",5',
      '2026-12-14 10:00:00,Dana,success,דנה,7',
    ]);
    expect([...toXlsx(rows, columnsFor(keys)).slice(0, 2)]).toEqual([0x50, 0x4b]);
  });
});

describe('computers', () => {
  const now = Date.parse('2026-12-14T10:10:00Z');
  it('is online when it checked in within two minutes and did not sign out', () => {
    expect(isOnline({last_seen_at: '2026-12-14T10:09:00Z', signed_out_at: null}, now)).toBe(true);
    expect(isOnline({last_seen_at: '2026-12-14T10:07:00Z', signed_out_at: null}, now)).toBe(false);
    expect(isOnline({last_seen_at: '2026-12-14T10:09:00Z', signed_out_at: '2026-12-14T10:09:30Z'}, now)).toBe(false);
  });
});
