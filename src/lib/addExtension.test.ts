import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import {parseWebstoreExtensionId} from './extensions';

const require = createRequire(import.meta.url);
const {packExtension} = require('../../electron/add-extension.cjs');
const made: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'add-ext-'));
  made.push(dir);
  return dir;
};
const write = (dir: string, files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), {recursive: true});
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
};
const unpack = (zip: Buffer, dir: string) => {
  const file = path.join(temp(), 'a.zip');
  fs.writeFileSync(file, zip);
  execFileSync('unzip', ['-q', '-o', file, '-d', dir]);
};
const pack = (picked: string) => packExtension(picked, {unpack, crxZipOffset: () => 12, tempDir: temp()});
const filesOf = (base64: string) => {
  const dir = temp();
  unpack(Buffer.from(base64, 'base64'), dir);
  return {dir, names: (fs.readdirSync(dir, {recursive: true}) as string[]).filter((n) => fs.statSync(path.join(dir, n)).isFile()).sort()};
};
afterEach(() => made.splice(0).forEach((dir) => fs.rmSync(dir, {recursive: true, force: true})));

describe('adding an extension from this computer', () => {
  const ext = {'manifest.json': '﻿{"manifest_version":3,"name":"__MSG_appName__","default_locale":"en"}', '_locales/en/messages.json': '{"appname":{"message":"My tool"}}',
    'js/שלום.js': 'x'.repeat(5000), '.env': 'SECRET', '.git/config': 'x', 'key.pem': 'x', '_metadata/a.json': '{}', 'empty.txt': ''};

  it('zips a folder, without hidden files and keys, under its real name', () => {
    const out = pack(write(temp(), ext));
    expect(out.name).toBe('My tool');
    const {dir, names} = filesOf(out.base64);
    expect(names).toEqual(['_locales/en/messages.json', 'empty.txt', 'js/שלום.js', 'manifest.json']);
    expect(fs.readFileSync(path.join(dir, 'js/שלום.js'), 'utf8')).toBe('x'.repeat(5000));
  });

  it('takes manifest.json, a .zip with the folder inside, and a .crx', () => {
    const dir = write(temp(), {'tool/manifest.json': '{"manifest_version":3,"name":"Tool"}', 'tool/a.js': '1'});
    expect(pack(path.join(dir, 'tool', 'manifest.json')).name).toBe('Tool');
    const zip = path.join(temp(), 'tool-1.2.zip');
    execFileSync('zip', ['-q', '-r', zip, 'tool'], {cwd: dir});
    expect(filesOf(pack(zip).base64).names).toEqual(['a.js', 'manifest.json']);
    const crx = path.join(temp(), 'tool.crx');
    fs.writeFileSync(crx, Buffer.concat([Buffer.from('Cr24'), Buffer.alloc(8), fs.readFileSync(zip)]));
    expect(pack(crx).name).toBe('Tool');
  });

  it('does not follow links out of the folder', () => {
    const dir = write(temp(), {'manifest.json': '{"manifest_version":3,"name":"L"}'});
    fs.symlinkSync('/etc/hosts', path.join(dir, 'hosts'));
    expect(filesOf(pack(dir).base64).names).toEqual(['manifest.json']);
  });

  it('refuses what is not an extension', () => {
    expect(() => pack(write(temp(), {'a.txt': 'x'}))).toThrow(/manifest/);
    expect(() => pack(write(temp(), {'manifest.json': '{"manifest_version":2,"name":"Old"}'}))).toThrow(/older browsers/);
    expect(() => pack(write(temp(), {'manifest.json': '{oops'}))).toThrow(/manifest/);
    expect(() => pack(path.join(write(temp(), {'a.zip': 'not a zip'}), 'a.zip'))).toThrow(/\.zip or \.crx/);
  });
});

it('reads Web Store links', () => {
  const id = 'eimadpbcbfnmbkopoojfekhnkhdbieeh';
  for (const text of [id, ` https://chromewebstore.google.com/detail/dark-reader/${id}?hl=en `, `chromewebstore.google.com/detail/x/${id}/reviews`,
    `https://chrome.google.com/webstore/detail/dark-reader/${id}`]) expect(parseWebstoreExtensionId(text)).toBe(id);
  for (const text of ['', 'dark reader', `https://evil.com/detail/${id}`, 'https://chromewebstore.google.com/']) expect(parseWebstoreExtensionId(text)).toBeNull();
});
