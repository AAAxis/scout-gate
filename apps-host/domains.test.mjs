import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanDomain, domainManager } from './domains.mjs';

function fixture() {
  const apps = { bakery: {}, shop: {} };
  let proof = [], v4 = [], v6 = [], issued = 0, saves = 0, tlsOK = true;
  const manager = domainManager({ apps, base: 'apps.scoutweb.one', save: async () => { saves++; },
    txt: async () => proof,
    lookup: async (host) => host === 'api.apps.scoutweb.one' ? { v4: ['203.0.113.5'], v6: [] } : { v4, v6 },
    certificate: async (host) => { assert.equal(manager.owner(host), 'bakery'); issued++; return tlsOK; },
  });
  return { apps, manager, prove: () => { proof = [`scout-apps-verify=${apps.bakery.customDomain.token}`]; }, point: () => { v4 = ['203.0.113.5']; },
    extraIPv6: () => { v6 = ['2001:db8::1']; }, extraIPv4: () => { v4.push('203.0.113.6'); },
    tlsFail: () => { tlsOK = false; }, get issued() { return issued; }, get saves() { return saves; } };
}

test('domain input rejects service hosts, IP addresses and URL tricks', () => {
  assert.equal(cleanDomain('https://MyBakery.com/'), 'mybakery.com');
  for (const x of ['localhost', '127.0.0.1', 'https://good.com@bad.com', 'good.com:443', 'good.com/path', 'api.scoutweb.one', '*.good.com', 'good..com', 'https://good.com#bad']) assert.equal(cleanDomain(x), '');
});

test('enter domain gives DNS instructions without routing or issuing SSL', async () => {
  const f = fixture(), out = await f.manager.connect('bakery', 'mybakery.com');
  assert.equal(out.status, 'proof');
  assert.equal(out.records[0].name, '_scout-apps.mybakery.com');
  assert.equal(out.records[1].type, 'A');
  assert.equal(out.records[1].value, '203.0.113.5');
  assert.equal(f.manager.owner('mybakery.com'), undefined);
  assert.equal(f.issued, 0);
});

test('ownership and DNS are both required; certificate verification completes setup', async () => {
  const f = fixture(); await f.manager.connect('bakery', 'www.mybakery.com');
  f.point(); assert.equal((await f.manager.check('bakery')).status, 'proof'); assert.equal(f.issued, 0);
  f.prove(); const out = await f.manager.check('bakery');
  assert.equal(out.status, 'connected'); assert.equal(f.issued, 1);
  assert.equal(out.records[1].type, 'A'); assert.equal(out.records[1].name, 'www.mybakery.com'); assert.equal(out.records[1].value, '203.0.113.5');
  assert.equal(f.manager.owner('www.mybakery.com'), 'bakery');
  await f.manager.check('bakery'); assert.equal(f.issued, 1);
  await f.manager.remove('bakery'); assert.equal(f.manager.owner('www.mybakery.com'), undefined);
  assert.deepEqual(f.manager.status('bakery'), { domain: null });
});

test('incorrect extra DNS addresses block certificate issuance', async () => {
  for (const extra of ['extraIPv4', 'extraIPv6']) {
    const f = fixture(); await f.manager.connect('bakery', 'mybakery.com'); f.prove(); f.point(); f[extra]();
    assert.equal((await f.manager.check('bakery')).status, 'dns'); assert.equal(f.issued, 0);
  }
});

test('certificate failures remain pending and are retried', async () => {
  const f = fixture(); await f.manager.connect('bakery', 'mybakery.com'); f.prove(); f.point(); f.tlsFail();
  assert.equal((await f.manager.check('bakery')).status, 'ssl');
  assert.equal((await f.manager.check('bakery')).status, 'ssl'); assert.equal(f.issued, 2);
});

test('unproved claims cannot steal a domain; fresh ownership proof can transfer it', async () => {
  const f = fixture();
  f.apps.shop.customDomain = { domain: 'mybakery.com', verified: true, pointsHere: true };
  await f.manager.connect('bakery', 'mybakery.com'); assert.equal(f.manager.owner('mybakery.com'), 'shop');
  f.prove(); f.point(); await f.manager.check('bakery'); assert.equal(f.manager.owner('mybakery.com'), 'bakery');
  assert.equal(f.apps.shop.customDomain, undefined);
});

test('offline apps and unrecognized names cannot connect; active domain must be disconnected before replacement', async () => {
  const f = fixture(); f.apps.bakery.off = true;
  await assert.rejects(f.manager.connect('bakery', 'mybakery.com'), { code: 'NOT_ONLINE' });
  await assert.rejects(f.manager.connect('missing', 'mybakery.com'), { code: 'NOT_FOUND' });
  f.apps.bakery.off = false; await f.manager.connect('bakery', 'mybakery.com'); f.prove(); f.point(); await f.manager.check('bakery');
  await assert.rejects(f.manager.connect('bakery', 'anotherbakery.com'), { code: 'HAS_DOMAIN' });
  f.apps.bakery.off = true; assert.equal(f.manager.owner('mybakery.com'), undefined);
  await f.manager.remove('bakery'); assert.equal(f.apps.bakery.customDomain, undefined);
});

test('country-code and delegated zones use unambiguous absolute record names', async () => {
  for (const domain of ['bakery.com.es', 'shop.bakery.co.uk', 'bakery.com']) {
    const f = fixture(), out = await f.manager.connect('bakery', domain);
    assert.equal(out.records[0].name, `_scout-apps.${domain}`);
    assert.equal(out.records[1].name, domain);
    assert.equal(out.records[1].type, 'A');
  }
});
