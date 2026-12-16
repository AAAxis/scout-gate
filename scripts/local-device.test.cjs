const assert = require('node:assert/strict');
const {realpath} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const {test} = require('node:test');
const {createLocalDevice} = require('../electron/local-device.cjs');
const {BY_NAME} = require('../electron/mcp/tools.cjs');

const env = {
  SCOUT_DEVICE_TOOL_KEY_ID: 'local-key',
  SCOUT_DEVICE_WORKSPACE: tmpdir(),
  SCOUT_DEVICE_EXECUTABLES: process.execPath,
  SCOUT_API_TOKEN: 'private',
  PATH: process.env.PATH,
};
const capture = async () => ({data: 'aW1hZ2U=', mimeType: 'image/jpeg'});
const signal = () => new AbortController().signal;
const shot = '/v1/device/screenshot';
const exec = '/v1/device/exec';

test('requires the configured key and rejects browser requests', () => {
  const local = createLocalDevice({env});
  const key = {id: 'local-key'};
  assert.doesNotThrow(() => local.authorize(key, {}));
  for (const [caller, headers] of [
    [null, {}], [{id: 'other-key'}, {}], [{...key, folderScope: []}, {}],
    [key, {origin: 'null'}], [key, {'sec-fetch-site': 'same-origin'}],
  ]) assert.throws(() => local.authorize(caller, headers), {status: 403});
  assert.throws(() => createLocalDevice({env: {}}).authorize(key, {}), {status: 403});
});

test('declines stale requests before taking a screenshot', async () => {
  const controller = new AbortController();
  const local = createLocalDevice({
    env,
    approve: async () => {
      controller.abort();
      return true;
    },
    capture: () => assert.fail('Captured without active consent'),
  });
  await assert.rejects(local.run(shot, {}, controller.signal), {status: 403});
});

test('returns an approved screenshot and refuses simultaneous actions', async () => {
  let respond;
  const local = createLocalDevice({
    env, approve: () => new Promise((resolve) => { respond = resolve; }), capture,
  });
  const request = local.run(shot, {}, signal());
  await assert.rejects(local.run(shot, {}, signal()), {status: 409});
  respond(true);
  assert.deepEqual((await request).image, await capture());
});

test('starts the configured executable with literal arguments and a fixed environment', async () => {
  const local = createLocalDevice({env, approve: async () => true});
  const command = {
    executable: process.execPath,
    args: ['-e', 'console.log(JSON.stringify([process.argv[1],process.cwd(),process.env.SCOUT_API_TOKEN]))', '--', 'draft file & stuff'],
    cwd: '/ignored',
  };
  const result = await local.run(exec, command, signal());
  assert.equal(result.exitCode, 0);
  assert.deepEqual(JSON.parse(result.stdout), ['draft file & stuff', await realpath(tmpdir()), null]);
});

test('rejects unlisted programs and skipped approval without starting a child', async () => {
  const local = createLocalDevice({
    env, approve: async () => false,
    execute: () => assert.fail('Executed without consent'),
  });
  await assert.rejects(local.run(exec, {executable: 'other'}, signal()), {status: 400});
  await assert.rejects(local.run(exec, {executable: process.execPath}, signal()), {status: 403});
});

test('MCP returns the screenshot as image content', async () => {
  const api = {post: async () => ({device: 'Test device', image: await capture()})};
  const answer = await BY_NAME.get('scout_device_screenshot').run({api, args: {}});
  assert.deepEqual(answer.content, [
    {type: 'text', text: 'Primary display on Test device'},
    {type: 'image', ...await capture()},
  ]);
});
