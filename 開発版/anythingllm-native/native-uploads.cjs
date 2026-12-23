'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const digest = value => createHash('sha256').update(value).digest('hex');
const maxBytes = 1024 * 1024;
const previewChars = 480;

function collectSources(files) {
  const sources = new Map();
  const taken = new Set();
  let byteCount = 0;
  if (!Array.isArray(files)) throw Error('Workspace uploads could not be read');
  for (const file of files) {
    if (typeof file?.pageContent !== 'string') continue;
    const text = file.pageContent;
    const name = String(file.title || file.filename || 'upload.txt').split(/[\\/]/).pop().slice(0, 160);
    const format = ({ '.csv': 'csv', '.tsv': 'tsv', '.json': 'json' })[path.extname(name).toLowerCase()] ?? 'text';
    const sha256 = digest(text);
    const key = digest(JSON.stringify([name, sha256]));
    if (taken.has(key)) continue;
    taken.add(key);
    byteCount += Buffer.byteLength(text);
    if (byteCount > maxBytes || sources.size >= 16) throw Error('Workspace uploads exceed the native work input budget');
    const id = 'upload:' + (sources.size + 1);
    sources.set(id, { id, key, name, format, sha256, text });
  }
  return sources;
}

function sourcePreviews(sources) {
  return [...sources.values()].map(({ id, name, format, text }) => ({
    id, name, format, preview: text.slice(0, previewChars), previewOnly: text.length > previewChars,
  }));
}

function bindSources(job, sources, root) {
  const bindings = [];
  for (const [key, formatKey] of [['source', 'format'], ['reference', 'referenceFormat']]) {
    const id = job[key];
    if (typeof id !== 'string' || !id.startsWith('upload:')) continue;
    const entry = sources.get(id);
    if (!entry) throw Error('Selected upload is outside the current conversation');
    if (!fs.existsSync(root)) fs.mkdirSync(root, { mode: 0o700 });
    const dir = fs.lstatSync(root);
    if (!dir.isDirectory() || dir.isSymbolicLink()) throw Error('Invalid upload snapshot directory');
    const file = path.join(root, entry.key);
    if (!fs.existsSync(file)) {
      const temporary = path.join(root, randomUUID() + '.tmp');
      try {
        fs.writeFileSync(temporary, entry.text, { flag: 'wx', mode: 0o600 });
        fs.renameSync(temporary, file);
      } finally {
        fs.rmSync(temporary, { force: true });
      }
    }
    const { name, format, sha256 } = entry;
    bindings.push({ id, name, format, sha256, file });
    job[key] = file;
    job[formatKey] = format;
  }
  verifyBindings(bindings, root);
  return bindings;
}

function verifyBindings(bindings, root) {
  if (!bindings.length) return;
  const dir = fs.lstatSync(root);
  if (!dir.isDirectory() || dir.isSymbolicLink()) throw Error('Invalid upload snapshot directory');
  for (const { id, file, name, sha256 } of bindings) {
    const key = digest(JSON.stringify([name, sha256]));
    if (!/^upload:(?:[1-9]|1[0-6])$/.test(id) || file !== path.join(root, key)) {
      throw Error('Invalid upload snapshot binding');
    }
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > maxBytes || digest(fs.readFileSync(file)) !== sha256) {
      throw Error('Upload snapshot changed; saved work was paused');
    }
  }
}

module.exports = { collectSources, sourcePreviews, bindSources, verifyBindings };
