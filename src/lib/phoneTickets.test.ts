import {beforeEach, describe, expect, it, vi} from 'vitest';

const open: Record<string, number> = {};
const openPhoneTunnel = vi.fn(async () => ({ok: true, port: 1}));
let onTicket = () => {};
vi.mock('../native', () => ({native: {phoneTunnels: async () => ({...open}), openPhoneTunnel}}));
vi.mock('./phonesApi', () => ({phonesApi: async () => {
  onTicket();
  return {ok: true, status: 200, body: {url: 'wss://host/adb/a'}};
}}));
const {refreshPhoneTickets} = await import('../hooks/usePhoneTickets');

describe('phone tunnels', () => {
  beforeEach(() => {
    openPhoneTunnel.mockClear();
    open.a = 5555;
    onTicket = () => {};
  });
  it('renews every open tunnel', async () => {
    await refreshPhoneTickets();
    expect(openPhoneTunnel).toHaveBeenCalledWith('a', 'wss://host/adb/a');
  });
  it('does not bring back one closed meanwhile', async () => {
    onTicket = () => { delete open.a; };
    await refreshPhoneTickets();
    expect(openPhoneTunnel).not.toHaveBeenCalled();
  });
});
