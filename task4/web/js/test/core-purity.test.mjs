// js/core is the pure, node-testable layer: imports only core/, i18n and the lazily loaded JSZip; no browser globals, no three.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const coreUrl = new URL('../core/', import.meta.url);
const dir = fileURLToPath(coreUrl);
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort();
// Comments name these globals freely ("the screen's window", "three.js"); only code counts.
const code = (f) => fs.readFileSync(dir + f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');

test('js/core has modules to check', () => {
  assert.ok(files.length >= 8, `only ${files.length} core modules`);
});

const ALLOWED = new Set(['../i18n/i18n.js', 'jszip']);

test('core modules import only from core/, i18n and JSZip', () => {
  const bad = [];
  for (const f of files) {
    const src = code(f);
    const specs = [...src.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])([^'"]+)\1/g)].map((m) => m[2]);
    for (const s of specs) if (!/^\.\/[\w.-]+\.js$/.test(s) && !ALLOWED.has(s)) bad.push(`${f}: ${s}`);
  }
  assert.deepEqual(bad, []);
});

test('core modules use no DOM, window, navigator, document or THREE', () => {
  const bad = [];
  for (const f of files) {
    const src = code(f);
    for (const id of ['document', 'window', 'navigator', 'THREE']) {
      if (new RegExp(String.raw`(?<![\w$.'"])${id}(?![\w$'"])`).test(src)) bad.push(`${f}: ${id}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('every core module imports under node', async () => {
  for (const f of files) {
    const mod = await import(new URL(f, coreUrl).href);
    assert.ok(Object.keys(mod).length > 0, `${f} exports nothing`);
  }
});
