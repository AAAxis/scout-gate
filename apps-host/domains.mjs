import { randomBytes } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import tls from 'node:tls';

const dns = new Resolver({ timeout: 2500, tries: 1 });
const missing = (e) => { if (['ENOTFOUND', 'ENODATA', 'ESERVFAIL', 'EREFUSED'].includes(e.code)) return []; throw e; };
const addresses = async (host) => ({ v4: await dns.resolve4(host).catch(missing), v6: await dns.resolve6(host).catch(missing) });
export class DomainProblem extends Error { constructor(code) { super(code); this.code = code; } }

export function cleanDomain(raw, reserved = []) {
  if (typeof raw !== 'string') return '';
  const text = raw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '').replace(/\.$/, '');
  if (!text || text.length > 253 || /[\s@:/?#]/.test(text)) return '';
  let host; try { host = new URL(`https://${text}`).hostname; } catch { return ''; }
  const labels = host.split('.');
  if (labels.length < 2 || !labels.every((x) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x)) || !/^(?:[a-z]{2,}|xn--[a-z0-9-]+)$/.test(labels.at(-1))) return '';
  const blocked = [...reserved, 'localhost', 'local', 'internal', 'invalid', 'test', 'example', 'scoutweb.one', 'vercel.app', 'azurewebsites.net'];
  return blocked.some((x) => x && (host === x || host.endsWith(`.${x}`))) ? '' : host;
}

// DNS panels want the label inside the zone, including common country-code zones.
function recordName(domain) {
  const labels = domain.split('.');
  const own = labels.length > 2 && labels.at(-1).length === 2 && /^(co|com|org|net|ac|gov|edu|gen|or|ne|muni|k12|idf)$/.test(labels.at(-2)) ? 3 : 2;
  return labels.slice(0, -own).join('.') || '@';
}

// Connect only to our own Caddy. SNI triggers its existing, restricted on-demand TLS;
// normal CA and hostname verification must succeed before the UI says HTTPS is ready.
export function provisionTLS(domain) {
  return new Promise((resolve) => {
    const socket = tls.connect({ host: '127.0.0.1', port: 443, servername: domain });
    const end = (ok) => { clearTimeout(timer); socket.destroy(); resolve(ok); };
    const timer = setTimeout(() => end(false), 12000);
    socket.once('secureConnect', () => end(socket.authorized));
    socket.once('error', () => end(false));
  });
}

export function domainManager({ apps, save, base, old, lookup = addresses, txt = (host) => dns.resolveTxt(host).then((rows) => rows.map((r) => r.join(''))).catch(missing), certificate = provisionTLS }) {
  const get = (name) => { const app = apps[name]; if (!app) throw new DomainProblem('NOT_FOUND'); return app; };
  const view = (entry) => entry ? {
    domain: entry.domain,
    status: !entry.verified ? 'proof' : !entry.pointsHere ? 'dns' : !entry.tlsReady ? 'ssl' : 'connected',
    records: entry.records ?? [],
  } : { domain: null };
  const owner = (host) => Object.keys(apps).find((name) => {
    const d = apps[name].customDomain;
    return d?.domain === host && d.verified && d.pointsHere && !apps[name].off;
  });
  async function check(name) {
    const app = get(name), d = app.customDomain;
    if (!d) return view(null);
    if (app.off) throw new DomainProblem('NOT_ONLINE');
    const proof = `scout-apps-verify=${d.token}`;
    // Require current proof while setting up. Once connected, keep ownership until disconnected,
    // like the existing page-domain flow; a new owner can replace it by proving a new token.
    const proved = d.verified || (await txt(`_scout-apps.${d.domain}`)).includes(proof);
    const [expected, actual] = await Promise.all([lookup(`api.${base}`), lookup(d.domain)]);
    if (!expected.v4.length) throw new DomainProblem('NOT_SET_UP');
    const pointsHere = actual.v4.length > 0 && actual.v4.every((ip) => expected.v4.includes(ip)) && actual.v6.length === 0;
    if (proved) {
      for (const other of Object.values(apps)) {
        if (other !== app && other.customDomain?.domain === d.domain && other.customDomain.verified) delete other.customDomain;
      }
    }
    const label = recordName(d.domain);
    d.verified = proved; d.pointsHere = pointsHere;
    d.records = [
      { type: 'TXT', name: label === '@' ? '_scout-apps' : `_scout-apps.${label}`, value: proof, ok: proved },
      ...(label === '@' ? expected.v4.map((ip) => ({ type: 'A', name: '@', value: ip, ok: pointsHere })) : [{ type: 'CNAME', name: label, value: `${name}.${base}`, ok: pointsHere }]),
    ];
    if (!proved || !pointsHere) d.tlsReady = false;
    await save(); // authorize the ask endpoint before triggering the TLS handshake
    if (proved && pointsHere && !d.tlsReady) { d.tlsReady = await certificate(d.domain); await save(); }
    return view(d);
  }
  return {
    owner,
    status: (name) => view(get(name).customDomain),
    check,
    async connect(name, raw) {
      const app = get(name), domain = cleanDomain(raw, [base, old]);
      if (!domain) throw new DomainProblem('BAD_DOMAIN');
      if (app.off) throw new DomainProblem('NOT_ONLINE');
      if (app.customDomain?.domain !== domain) {
        if (app.customDomain?.verified) throw new DomainProblem('HAS_DOMAIN');
        app.customDomain = { domain, token: randomBytes(24).toString('hex'), verified: false, pointsHere: false, tlsReady: false };
        await save();
      }
      return check(name);
    },
    async remove(name) { delete get(name).customDomain; await save(); return { removed: true }; },
  };
}
