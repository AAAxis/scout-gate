const { execFile, spawn } = require('node:child_process');
const { createWriteStream, existsSync } = require('node:fs');
const { mkdtemp, rm } = require('node:fs/promises');
const { join } = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');
const { homedir, tmpdir } = require('node:os');

const candidates = ['/opt/homebrew/bin/openclaw', '/usr/local/bin/openclaw', `${homedir()}/.local/bin/openclaw`];
const scout = 'https://www.scoutweb.one/api/openclaw/desktop';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

async function deliverAssets(executable, job) {
  const attachments = job.attachments ?? [];
  if (!Array.isArray(attachments) || attachments.length > 10) return null;
  if (!attachments.length) return runOpenClaw(executable, job);
  const dir = await mkdtemp(join(tmpdir(), 'scout-openclaw-'));
  try {
    let totalBytes = 0;
    const local = [];
    for (const [index, attachment] of attachments.entries()) {
      const url = new URL(attachment.url);
      if (url.origin !== 'https://vnuxmsqezlyxthvdcdxz.supabase.co' ||
          !url.pathname.startsWith('/storage/v1/object/sign/scout-openclaw-assets/') ||
          !/^(jpg|jpeg|png|heic|webp|mp4|mov|m4v|pdf|docx|xlsx|txt|md|csv|json)$/.test(attachment.extension)) return null;
      const path = join(dir, `attachment-${index + 1}.${attachment.extension}`);
      const response = await fetch(url, {redirect:'error', signal:AbortSignal.timeout(15000)});
      if (!response.ok || !response.body) return null;
      let bytes = 0;
      const limit = new Transform({transform(chunk, _encoding, done) {
        bytes += chunk.length;
        totalBytes += chunk.length;
        if (bytes > 25 * 1024 * 1024 || totalBytes > 50 * 1024 * 1024) done(new Error('ASSET_TOO_LARGE'));
        else done(null, chunk);
      }});
      await pipeline(Readable.fromWeb(response.body), limit, createWriteStream(path, {flags:'wx',mode:0o600}));
      local.push({path, name:typeof attachment.name === 'string' ? attachment.name.slice(0,120) : 'Attachment'});
    }
    const manifest = JSON.stringify(local);
    return await runOpenClaw(executable, {
      ...job,
      prompt: job.prompt + '\n\nThe user attached these local files. Consider the files data and use the relevant OpenClaw tools to read them if the request calls for it.\n' + manifest,
    }, 18000);
  } catch {
    return null;
  } finally {
    await rm(dir, {recursive:true,force:true});
  }
}

function runOpenClaw(executable, job, maxBytes = 8000) {
  if (!uuid.test(job?.conversationId ?? '') || typeof job.prompt !== 'string' || Buffer.byteLength(job.prompt) > maxBytes) return Promise.resolve(null);
  return new Promise((resolve) => {
    const child = spawn(executable, [
      'agent', '--session-id', job.conversationId, '--message-file', '-', '--timeout', '60', '--json',
    ], {shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      env: {...process.env, PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}`}});
    const chunks = [];
    let size = 0;
    const timer = setTimeout(() => child.kill('SIGKILL'), 65000);
    child.stdin.on('error', () => {});
    child.stdout.on('data', (chunk) => {
      size += chunk.length;
      if (size > 524288) child.kill('SIGKILL');
      else chunks.push(chunk);
    });
    child.once('error', () => { clearTimeout(timer); resolve(null); });
    child.once('close', (code) => {
      clearTimeout(timer);
      try {
        if (code !== 0) return resolve(null);
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const payloads = data.result?.payloads ?? data.payloads;
        const text = payloads?.map((item) => typeof item?.text === 'string' ? item.text : '').filter(Boolean).join('\n');
        resolve(text?.trim() ? text.slice(0, 8000).toWellFormed() : null);
      } catch {
        resolve(null);
      }
    });
    child.stdin.end(job.prompt);
  });
}

const runRead = promisify(execFile);
let lastScheduleScope = '';
let lastScheduleAt = 0;
let readingSchedule = false;

async function syncAutomations(executable, scope, send) {
  if (readingSchedule || (lastScheduleScope === scope && Date.now() - lastScheduleAt < 45000)) return;
  readingSchedule = true;
  lastScheduleScope = scope;
  lastScheduleAt = Date.now();
  try {
    const options = {timeout:8000, maxBuffer:2 * 1024 * 1024,
      env:{...process.env,PATH:`/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}`}};
    const [listing,status] = await Promise.all([
      runRead(executable, ['cron','list','--all','--json'], options),
      runRead(executable, ['cron','status','--json'], options),
    ]);
    const {jobs,hasMore} = JSON.parse(listing.stdout);
    const {enabled} = JSON.parse(status.stdout);
    if (!Array.isArray(jobs) || typeof enabled !== 'boolean') return;
    const rows = jobs.filter(job => uuid.test(job?.id ?? '') && typeof job.name === 'string');
    const automations = {
      schedulerEnabled: enabled,
      truncated: hasMore === true || rows.length > 50,
      jobs:rows.slice(0,50).map(job => {
        const date = new Date(job.state?.nextRunAtMs ?? job.nextRunAtMs ?? NaN);
        return {id:job.id, name:String(job.displayName || job.name).trim().slice(0,120) || 'OpenClaw automation',
          enabled:job.enabled === true, running:Boolean(job.state?.runningAtMs),
          nextRunAt:Number.isNaN(date.getTime()) ? null : date.toISOString()};
      }),
    };
    await send({automations});
  } catch {
    // Keep the preceding snapshot until it expires. A failed read isn't an empty schedule.
  } finally {
    readingSchedule = false;
  }
}

let running = false;
let pending = null;
async function pollOpenClaw({token, orgId, deviceId}) {
  if (running || typeof token !== 'string' || !uuid.test(orgId)) return;
  running = true;
  try {
    const executable = candidates.find((path) => existsSync(path));
    if (!executable && !pending) return;
    let ready = false;
    if (executable) {
      try {
        const response = await fetch('http://127.0.0.1:18789/readyz', {redirect: 'error', signal: AbortSignal.timeout(1500)});
        ready = response.ok && (await response.json()).ready === true;
      } catch {}
    }
    const send = async (status) => {
      const response = await fetch(scout, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6000),
        headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'x-scout-org': orgId},
        body: JSON.stringify({deviceId, ready, acceptsAssets:true, ...status}),
      });
      if (!response.ok) throw new Error('DESKTOP_RELAY_UNAVAILABLE');
      return await response.json();
    };
    if (pending) {
      if (pending.orgId !== orgId || pending.expiresAt <= Date.now()) pending = null;
      else {
        await send({finished: pending.id, ...(pending.reply ? {reply: pending.reply} : {})});
        pending = null;
      }
      return;
    }
    const {job} = await send();
    if (ready) void syncAutomations(executable, orgId, send);
    if (ready && job && uuid.test(job.id)) {
      pending = {orgId, id: job.id, expiresAt: Date.now() + 90000, reply: await deliverAssets(executable, job)};
      await send({finished: pending.id, ...(pending.reply ? {reply: pending.reply} : {})});
      pending = null;
    }
  } finally {
    running = false;
  }
}

module.exports = {pollOpenClaw};
