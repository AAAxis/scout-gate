const {execFile} = require('node:child_process');
const {realpath, stat} = require('node:fs/promises');
const {hostname} = require('node:os');
const path = require('node:path');

const EXEC = '/v1/device/exec';
const CONTROL_CHARACTER = /[\p{Cc}\p{Cf}]/u;
const CHILD_ENV = new Set(['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'LANG']);

class DeviceToolError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function createLocalDevice({approve, capture, env = process.env, execute = execFile}) {
  const device = hostname();
  const allowedExecutables = (env.SCOUT_DEVICE_EXECUTABLES || '').split(path.delimiter).filter(path.isAbsolute);
  let active = false;

  function authorize(key, headers) {
    if (!env.SCOUT_DEVICE_TOOL_KEY_ID || key?.id !== env.SCOUT_DEVICE_TOOL_KEY_ID ||
        key.folderScope || headers.origin !== undefined || headers['sec-fetch-site'] !== undefined) {
      throw new DeviceToolError(403, 'Device tools require the configured local automation key.');
    }
  }

  async function resolveCommand(body) {
    const {executable, args = []} = body;
    if (typeof executable !== 'string' || !allowedExecutables.includes(executable) ||
        !Array.isArray(args) || args.length > 24 ||
        Array.from(args).some((arg) => typeof arg !== 'string' || arg.length > 256 || CONTROL_CHARACTER.test(arg)) ||
        JSON.stringify(args).length > 3000) {
      throw new DeviceToolError(400, 'Choose an approved executable and provide up to 24 short argument strings.');
    }
    const workspace = env.SCOUT_DEVICE_WORKSPACE || '';
    if (!path.isAbsolute(workspace)) {
      throw new DeviceToolError(503, 'Configure an absolute device workspace before running commands.');
    }
    try {
      const [file, cwd] = await Promise.all([realpath(executable), realpath(workspace)]);
      if (!(await stat(cwd)).isDirectory() || !(await stat(file)).isFile()) throw new Error();
      return {file, cwd, args: [...args]};
    } catch {
      throw new DeviceToolError(503, 'The configured executable or workspace is unavailable.');
    }
  }

  async function run(route, body, signal) {
    if (active) throw new DeviceToolError(409, 'A device action is already active.');
    active = true;
    try {
      const command = route === EXEC ? await resolveCommand(body) : null;
      const approvalSignal = AbortSignal.any([signal, AbortSignal.timeout(45000)]);
      approvalSignal.throwIfAborted();
      const confirmed = await approve({
        action: command ? 'Run command' : 'Share screenshot',
        target: device,
        detail: command ?
          `Executable: ${JSON.stringify(command.file)}\nArguments: ${JSON.stringify(command.args)}\nFolder: ${JSON.stringify(command.cwd)}` :
          'This shares an image of the primary display with the requesting agent.',
        signal: approvalSignal,
      });
      if (!confirmed || approvalSignal.aborted) throw new DeviceToolError(403, 'Device action was not approved.');
      if (!command) {
        const image = await capture();
        signal.throwIfAborted();
        return {device, image};
      }
      const childEnv = Object.fromEntries(Object.entries(env).filter(([name]) => CHILD_ENV.has(name.toUpperCase())));
      const result = await new Promise((resolve, reject) => {
        execute(command.file, command.args, {
          cwd: command.cwd, env: childEnv, signal, shell: false, windowsHide: true,
          timeout: 15000, maxBuffer: 128 * 1024,
        }, (error, stdout, stderr) => {
          if (error && (!Number.isInteger(error.code) || error.killed)) {
            reject(new DeviceToolError(422, 'Command failed to start or exceeded its runtime or output limit.'));
            return;
          }
          resolve({exitCode: error?.code ?? 0, stdout, stderr});
        });
      });
      return {device, ...result};
    } finally {
      active = false;
    }
  }

  return {authorize, run};
}

module.exports = {createLocalDevice, DeviceToolError};
