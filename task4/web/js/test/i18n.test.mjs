import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CS } from '../i18n/i18n-cs.js';
import { csPlural, detectLang, format, lang, langSwitchUrl, setLang, t, tn } from '../i18n/i18n.js';

test('detectLang: ?lang= first, then the stored choice, then the browser languages, else English', () => {
  assert.equal(detectLang({ search: '?lang=cs', languages: ['en-US'] }), 'cs');
  assert.equal(detectLang({ search: '?lang=en', stored: 'cs', languages: ['cs-CZ'] }), 'en');
  assert.equal(detectLang({ search: '?lang=de', stored: 'cs' }), 'cs', 'unsupported ?lang= falls through');
  assert.equal(detectLang({ stored: 'cs', languages: ['en'] }), 'cs');
  assert.equal(detectLang({ stored: 'xx', languages: ['en'] }), 'en');
  assert.equal(detectLang({ languages: ['cs-CZ', 'en'] }), 'cs');
  assert.equal(detectLang({ languages: ['sk'] }), 'cs', 'Slovak reads Czech best');
  assert.equal(detectLang({ languages: ['de-DE', 'en-GB', 'cs'] }), 'en', 'the first supported one wins');
  assert.equal(detectLang({ languages: ['de-DE', 'fr'] }), 'en', 'unknown: English');
  assert.equal(detectLang({ languages: ['CS_cz'] }), 'cs');
  assert.equal(detectLang(), 'en');
});

test('langSwitchUrl: drops ?lang= and keeps the rest; sets it when storage is off', () => {
  assert.equal(langSwitchUrl('https://x/web/?site=ntk&lang=en#a', 'cs'), 'https://x/web/?site=ntk#a');
  assert.equal(langSwitchUrl('https://x/web/manage.html?session=s1', 'en'), 'https://x/web/manage.html?session=s1');
  assert.equal(langSwitchUrl('https://x/web/?site=ntk&lang=en', 'cs', false), 'https://x/web/?site=ntk&lang=cs');
});

test('format: {name} placeholders', () => {
  assert.equal(format('site {site}, {n} m', { site: 'ntk', n: 0 }), 'site ntk, 0 m');
  assert.equal(format('keep {x}', {}), 'keep {x}');
  assert.equal(format('no vars'), 'no vars');
});

test('csPlural: 1 / 2 to 4 / 0, 5+ and fractions', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 11, 22, 1.5].map(csPlural), [2, 0, 1, 1, 1, 2, 2, 2, 2]);
});

test('t / tn: English by default (node), Czech after setLang, English fallback', () => {
  assert.equal(lang, 'en');
  assert.equal(t('Start AR'), 'Start AR');
  assert.equal(t('site {site}', { site: 'x' }), 'site x');
  assert.equal(tn(1, '{n} hotspot', '{n} hotspots'), '1 hotspot');
  assert.equal(tn(3, '{n} hotspot', '{n} hotspots'), '3 hotspots');
  try {
    setLang('cs');
    assert.equal(t('Start AR'), 'Spustit AR');
    assert.equal(t('site {site}', { site: 'x' }), 'lokalita x');
    assert.equal(t('No such English text'), 'No such English text');
    assert.deepEqual([1, 3, 5].map((n) => tn(n, '{n} hotspot', '{n} hotspots')), ['1 hotspot', '3 hotspoty', '5 hotspotů']);
  } finally { setLang('en'); }
  assert.equal(setLang('de'), 'en');
});

test('Czech dictionary: no em dashes, placeholders match the English, plural entries have three forms', () => {
  for (const [en, cs] of Object.entries(CS)) {
    const forms = Array.isArray(cs) ? cs : [cs];
    if (Array.isArray(cs)) assert.equal(cs.length, 3, en);
    const ph = (x) => [...new Set(x.match(/\{\w+\}/g) || [])].sort().join();
    for (const f of forms) {
      assert.equal(typeof f, 'string', en);
      assert.ok(!/—/.test(f), `em dash in "${f}"`);
      assert.equal(ph(f), ph(en), `placeholders of "${en}"`);
    }
  }
});

test('every literal t() / tn() text in web/js has a Czech entry', () => {
  const dir = fileURLToPath(new URL('../', import.meta.url));
  const missing = [];
  let found = 0;
  const lit = String.raw`('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")`;
  const re = new RegExp(String.raw`(?<![\w.$])(?:tr?\(\s*|tn\([^,()]+(?:\([^()]*\))?,\s*)${lit}`, 'g');
  // Recursive: the feature folders (ar/, sim/, manage/, share/, ...) import '../i18n/i18n.js'.
  const files = fs.readdirSync(dir, { recursive: true }).map((x) => x.split(path.sep).join('/'))
    .filter((x) => x.endsWith('.js') && !x.startsWith('test/') && !path.basename(x).startsWith('i18n'));
  for (const f of files) {
    const src = fs.readFileSync(dir + f, 'utf8');
    if (!/from '(?:\.\.?\/)+(?:i18n\/)?i18n\.js'/.test(src)) continue;
    const keys = [...src.matchAll(re)].map((m) => m[1]);
    // t(cond ? 'a' : 'b'): the branches of a one-line ternary (tr: the alias where t is a local name)
    for (const m of src.matchAll(new RegExp(String.raw`(?<![\w.$])tr?\([^'"()?]+\?\s*${lit}\s*:\s*${lit}\s*[,)]`, 'g'))) keys.push(m[1], m[2]);
    for (const k of keys) {
      const key = Function(`return ${k}`)();
      found++;
      if (!(key in CS)) missing.push(`${f}: ${key}`);
    }
  }
  assert.ok(found > 50, `only ${found} texts found`);
  assert.deepEqual(missing, []);
});
