// Adding a browser extension from this computer: a folder, a .zip or a .crx
// becomes one clean zip that the workspace's other computers can unpack.
// Written here rather than with the system's zip, which Windows does not have.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const MAX_ZIP = 50 * 1024 * 1024; // what the storage bucket takes
const MAX_RAW = 300 * 1024 * 1024;

// Left out: hidden files (.git, .env), private keys, and folders the Web Store
// or macOS add, which the browser refuses in an unpacked extension.
const skip = (name) => name.startsWith('.') || /\.pem$/i.test(name) || name === '__MACOSX' || name === '_metadata';

function listFiles(dir, rel = '', out = []) {
  for (const entry of fs.readdirSync(path.join(dir, rel), {withFileTypes: true})) {
    if (skip(entry.name)) continue;
    const name = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) listFiles(dir, name, out);
    else if (entry.isFile()) out.push(name); // links are not followed
  }
  return out;
}

function zipDir(dir) {
  const locals = [], central = [];
  let offset = 0, raw = 0, count = 0;
  for (const name of listFiles(dir)) {
    raw += fs.statSync(path.join(dir, name)).size;
    if (raw > MAX_RAW || ++count > 65000) throw new Error('That extension is too big to share (50 MB at most).');
    const body = fs.readFileSync(path.join(dir, name));
    const packed = zlib.deflateRawSync(body);
    const label = Buffer.from(name, 'utf8');
    const meta = Buffer.alloc(26);
    meta.writeUInt16LE(20, 0);
    meta.writeUInt16LE(0x0800, 2); // names are UTF-8
    meta.writeUInt16LE(8, 4);
    meta.writeUInt16LE(0x21, 8); // 1 January 1980
    meta.writeUInt32LE(zlib.crc32(body), 10);
    meta.writeUInt32LE(packed.length, 14);
    meta.writeUInt32LE(body.length, 18);
    meta.writeUInt16LE(label.length, 22);
    const at = Buffer.alloc(14);
    at.writeUInt32LE((0o100644 << 16) >>> 0, 6);
    at.writeUInt32LE(offset, 10);
    // Marked as made on Unix: macOS's unzip breaks names in other alphabets otherwise.
    central.push(Buffer.from([0x50, 0x4b, 1, 2, 20, 3]), meta, at, label);
    locals.push(Buffer.from([0x50, 0x4b, 3, 4]), meta, label, packed);
    offset += 30 + label.length + packed.length;
  }
  const size = central.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  const zip = Buffer.concat([...locals, ...central, end]);
  if (zip.length > MAX_ZIP) throw new Error('That extension is too big to share (50 MB at most).');
  return zip;
}

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch {
    return null;
  }
};

/** The name a person knows it by: the manifest's, also when that is kept in a language file. */
function extensionName(dir) {
  const manifest = readJson(path.join(dir, 'manifest.json'));
  const raw = typeof manifest?.name === 'string' ? manifest.name.trim() : '';
  const key = /^__MSG_(\w+)__$/.exec(raw)?.[1];
  if (!key) return raw.slice(0, 100);
  if (!/^[\w-]+$/.test(manifest.default_locale || '')) return '';
  const texts = readJson(path.join(dir, '_locales', manifest.default_locale, 'messages.json')) || {};
  const found = Object.keys(texts).find((name) => name.toLowerCase() === key.toLowerCase());
  return String(texts[found]?.message || '').trim().slice(0, 100);
}

/** The browser skips Manifest V2 extensions without a word, so they are refused when added. */
const TOO_OLD = 'That extension is made for older browsers and won’t load (Manifest V2).';
const tooOld = (dir) => Number(readJson(path.join(dir, 'manifest.json'))?.manifest_version) !== 3;

/** The folder with manifest.json: this one, or the only folder inside it. */
function extensionRoot(dir) {
  if (readJson(path.join(dir, 'manifest.json'))) return dir;
  const inside = fs.readdirSync(dir, {withFileTypes: true}).filter((entry) => !skip(entry.name));
  const only = inside.length === 1 && inside[0].isDirectory() ? path.join(dir, inside[0].name) : '';
  return only && readJson(path.join(only, 'manifest.json')) ? only : '';
}

/** Reads what was picked. `unpack(zip, dir)` and `crxZipOffset` are main.cjs's own. */
function packExtension(picked, {unpack, crxZipOffset, tempDir}) {
  let dir = picked;
  if (fs.statSync(picked).isFile()) {
    if (path.basename(picked).toLowerCase() === 'manifest.json') {
      dir = path.dirname(picked);
    } else {
      if (fs.statSync(picked).size > MAX_ZIP) throw new Error('That extension is too big to share (50 MB at most).');
      const bytes = fs.readFileSync(picked);
      const magic = bytes.toString('latin1', 0, 4);
      if (magic !== 'Cr24' && magic !== 'PK\x03\x04') throw new Error('Pick an extension’s .zip or .crx file, or its folder.');
      unpack(magic === 'Cr24' ? bytes.subarray(crxZipOffset(bytes)) : bytes, tempDir);
      dir = tempDir;
    }
  }
  const root = extensionRoot(dir);
  if (!root) throw new Error('That isn’t a browser extension: there is no readable manifest.json in it.');
  if (tooOld(root)) throw new Error(TOO_OLD);
  const fallback = path.basename(picked.endsWith('manifest.json') ? root : picked).replace(/\.(zip|crx)$/i, '');
  return {name: extensionName(root) || fallback, base64: zipDir(root).toString('base64')};
}

module.exports = {packExtension, zipDir, extensionName, extensionRoot, tooOld, TOO_OLD};
