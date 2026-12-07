// Scout cloud runner supervisor (Windows). Runs as SYSTEM from a scheduled
// task at boot (see setup.ps1) and, once a minute:
//
//   1. asks scoutweb.one which workspaces this machine runs
//      (GET /api/runners/machine, machine token from machine.json);
//   2. for each one makes sure there is
//        - a local Windows user swXXXXXXXXXXXX (its own profile folder, so its
//          browser profiles, cookies and logins are unreadable to the others),
//        - orgs\<user>\config.json readable by that user and SYSTEM only,
//          holding the token it trades for its workspace runner's session,
//        - a scheduled task that runs Scout Web as that user, and that the task
//          is running;
//   3. removes users of workspaces that left: stops their app and deletes the
//      user with its profile folder (its browser data goes with it);
//   4. installs or updates Scout Web from the release feed, stopping every app
//      first -- the copies never update themselves in runner mode;
//   5. reports each workspace's state back (POST /api/runners/machine).
//
// Plain Node 20, no dependencies.

import {execFile} from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';

const run = promisify(execFile);
const ROOT = 'C:\\ProgramData\\ScoutRunner';
const APP_DIR = 'C:\\ScoutRunner\\app';
const APP_EXE = path.join(APP_DIR, 'Scout Web.exe');
const FEED = 'https://pub-ab898453f3794cc8b9d0117b4111a778.r2.dev';
const LOOP_MS = 60_000;
const USER_RE = /^sw[0-9a-f]{12}$/;

const machine = JSON.parse(fs.readFileSync(path.join(ROOT, 'machine.json'), 'utf8'));
const api = machine.api.replace(/\/$/, '');

function log(...args) {
  const line = `${new Date().toISOString()} ${args.join(' ')}\n`;
  process.stdout.write(line);
  try {
    fs.appendFileSync(path.join(ROOT, 'supervisor.log'), line);
  } catch {}
}

async function sh(file, args, {ok = [0], env} = {}) {
  try {
    const out = await run(file, args, {windowsHide: true, maxBuffer: 8 * 1024 * 1024, env: env ? {...process.env, ...env} : process.env});
    return {code: 0, out: out.stdout};
  } catch (error) {
    if (ok.includes(error.code)) return {code: error.code, out: error.stdout || ''};
    throw new Error(`${file} ${args[0] || ''}: ${(error.stderr || error.message || '').toString().trim().slice(0, 300)}`);
  }
}

const ps = (script, env) => sh('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {env});

async function call(method, route, body) {
  const res = await fetch(`${api}${route}`, {
    method,
    headers: {Authorization: `Bearer ${machine.token}`, 'X-Runner': machine.runner, 'Content-Type': 'application/json'},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`${method} ${route}: HTTP ${res.status}`);
  return res.json();
}

// -- Windows users -----------------------------------------------------------

async function localUsers() {
  const {out} = await ps("Get-LocalUser | Where-Object { $_.Name -like 'sw*' } | ForEach-Object { $_.Name }");
  return out.split(/\r?\n/).map((s) => s.trim()).filter((s) => USER_RE.test(s));
}

function passwordFile(user) {
  return path.join(ROOT, 'users', `${user}.pw`);
}

// Only SYSTEM and Administrators may read a file; with `user`, that user too.
async function lockDown(target, user) {
  const args = [target, '/inheritance:r', '/grant:r', 'SYSTEM:(OI)(CI)F', '/grant:r', 'Administrators:(OI)(CI)F'];
  if (user) args.push('/grant:r', `${user}:(OI)(CI)R`);
  await sh('icacls.exe', args);
}

async function ensureUser(user) {
  if (!USER_RE.test(user)) throw new Error(`bad user name ${user}`);
  const pwFile = passwordFile(user);
  if (!fs.existsSync(pwFile)) {
    // Never typed by anyone: the scheduled task is its only use.
    const pw = `${crypto.randomBytes(18).toString('base64url')}aA1!`;
    fs.mkdirSync(path.dirname(pwFile), {recursive: true});
    await lockDown(path.dirname(pwFile));
    fs.writeFileSync(pwFile, pw);
  }
  const pw = fs.readFileSync(pwFile, 'utf8').trim();
  const exists = (await localUsers()).includes(user);
  if (!exists) {
    log('creating user', user);
    // The password goes through the environment, never a command line.
    await ps(`$p = ConvertTo-SecureString $env:SW_PW -AsPlainText -Force; ` +
      `New-LocalUser -Name '${user}' -Password $p -PasswordNeverExpires -UserMayNotChangePassword -AccountNeverExpires -Description 'Scout Web cloud runner' | Out-Null`, {SW_PW: pw});
    // Allowed to run a batch job (the scheduled task), nothing interactive.
    await ps(`$tmp = New-TemporaryFile; secedit /export /cfg $tmp.FullName /areas USER_RIGHTS | Out-Null; ` +
      `$c = Get-Content $tmp.FullName; $sid = (New-Object System.Security.Principal.NTAccount('${user}')).Translate([System.Security.Principal.SecurityIdentifier]).Value; ` +
      `$c = $c -replace '^(SeBatchLogonRight = .*)$', ('$1,*' + $sid); ` +
      `if (-not ($c -match '^SeBatchLogonRight')) { $c = $c -replace '^\\[Privilege Rights\\]$', ('[Privilege Rights]' + [Environment]::NewLine + 'SeBatchLogonRight = *' + $sid) }; ` +
      `Set-Content $tmp.FullName $c; secedit /configure /db secedit.sdb /cfg $tmp.FullName /areas USER_RIGHTS | Out-Null; Remove-Item $tmp.FullName`);
  }
  return pw;
}

async function writeConfig(a) {
  const dir = path.join(ROOT, 'orgs', a.windows_user);
  fs.mkdirSync(dir, {recursive: true});
  const file = path.join(dir, 'config.json');
  const body = JSON.stringify({api, runner: machine.runner, org: a.org_id, token: a.token});
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (old !== body) fs.writeFileSync(file, body);
  const launcher = path.join(dir, 'start.cmd');
  fs.writeFileSync(launcher, `@echo off\r\nset SCOUT_RUNNER_CONFIG=${file}\r\n"${APP_EXE}" --disable-gpu\r\n`);
  await lockDown(dir, a.windows_user);
  return launcher;
}

const taskName = (user) => `ScoutRunner-${user}`;

async function taskState(user) {
  const {code, out} = await sh('schtasks.exe', ['/Query', '/TN', taskName(user), '/FO', 'CSV', '/NH'], {ok: [0, 1]});
  if (code !== 0) return null;
  return /"Running"/.test(out) ? 'running' : 'ready';
}

async function ensureTask(user, pw, launcher) {
  if ((await taskState(user)) === null) {
    log('creating task for', user);
    await ps(`$a = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument '/c ""${launcher}""'; ` +
      `$t = New-ScheduledTaskTrigger -AtStartup; ` +
      `$s = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1); ` +
      `Register-ScheduledTask -TaskName '${taskName(user)}' -Action $a -Trigger $t -Settings $s -User '${user}' -Password $env:SW_PW -RunLevel Limited -Force | Out-Null`, {SW_PW: pw});
  }
  if ((await taskState(user)) !== 'running') {
    log('starting', user);
    await sh('schtasks.exe', ['/Run', '/TN', taskName(user)]);
  }
}

async function stopUserApps(user) {
  await sh('schtasks.exe', ['/End', '/TN', taskName(user)], {ok: [0, 1]});
  await sh('taskkill.exe', ['/F', '/T', '/FI', `USERNAME eq ${user}`], {ok: [0, 1, 128]});
}

async function removeUser(user) {
  log('removing user', user);
  await stopUserApps(user);
  await sh('schtasks.exe', ['/Delete', '/TN', taskName(user), '/F'], {ok: [0, 1]});
  await ps(`Get-CimInstance Win32_UserProfile | Where-Object { $_.LocalPath -like '*\\${user}' } | Remove-CimInstance`).catch(() => {});
  await sh('net.exe', ['user', user, '/delete'], {ok: [0, 2]});
  fs.rmSync(path.join(ROOT, 'orgs', user), {recursive: true, force: true});
  fs.rmSync(passwordFile(user), {force: true});
}

// -- The app -----------------------------------------------------------------

function installedVersion() {
  try {
    return fs.readFileSync(path.join(ROOT, 'app-version.txt'), 'utf8').trim();
  } catch {
    return null;
  }
}

async function ensureApp(users) {
  const yml = await (await fetch(`${FEED}/latest.yml`, {signal: AbortSignal.timeout(20_000)})).text();
  const version = /^version:\s*(\S+)/m.exec(yml)?.[1];
  const file = /^\s*-?\s*url:\s*(\S+\.exe)/m.exec(yml)?.[1];
  const sha512 = /^\s*sha512:\s*(\S+)/m.exec(yml)?.[1];
  if (!version || !file || !sha512) throw new Error('release feed unreadable');
  if (version === installedVersion() && fs.existsSync(APP_EXE)) return version;

  log('installing Scout Web', version);
  const res = await fetch(`${FEED}/${file}`, {signal: AbortSignal.timeout(600_000)});
  if (!res.ok) throw new Error(`download ${file}: HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (crypto.createHash('sha512').update(bytes).digest('base64') !== sha512) throw new Error('installer checksum mismatch');
  const setup = path.join(ROOT, 'setup.exe');
  fs.writeFileSync(setup, bytes);
  for (const user of users) await stopUserApps(user);
  await sh(setup, ['/S', '/allusers', `/D=${APP_DIR}`]);
  fs.rmSync(setup, {force: true});
  fs.writeFileSync(path.join(ROOT, 'app-version.txt'), version);
  return version;
}

// -- Loop ----------------------------------------------------------------------

async function once() {
  const {assignments} = await call('GET', '/api/runners/machine');
  const wanted = new Map(assignments.filter((a) => USER_RE.test(a.windows_user)).map((a) => [a.windows_user, a]));
  const present = await localUsers();

  const version = await ensureApp([...present]);

  for (const user of present) {
    if (!wanted.has(user)) await removeUser(user).catch((e) => log('remove failed', user, e.message));
  }

  const report = [];
  for (const [user, a] of wanted) {
    try {
      const pw = await ensureUser(user);
      const launcher = await writeConfig(a);
      await ensureTask(user, pw, launcher);
      report.push({org_id: a.org_id, state: (await taskState(user)) === 'running' ? 'running' : 'pending'});
    } catch (error) {
      log('workspace failed', user, error.message);
      report.push({org_id: a.org_id, state: 'error', error: error.message});
    }
  }
  await call('POST', '/api/runners/machine', {version, assignments: report});
}

async function loop() {
  for (;;) {
    try {
      await once();
    } catch (error) {
      log('loop error', error.message);
    }
    await new Promise((r) => setTimeout(r, LOOP_MS));
  }
}

log('supervisor starting', machine.runner);
void loop();
