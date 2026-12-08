// English / Czech UI text. The English text is the key: t('Start AR') is 'Start AR' in English and the Czech
// dictionary's entry (js/i18n/i18n-cs.js) in Czech, falling back to the English. {name} placeholders are filled from
// vars. Static HTML is translated the same way on load (localizeDom: text nodes, title / aria-label /
// placeholder; translate="no" opts out). Data from the server (manifest titles, site names) is not translated.
// Language: ?lang=cs|en (kept in localStorage, ?lang=auto forgets it), else the browser's languages (cs or sk:
// Czech; en: English), else English. Node (tests) is English unless setLang() says otherwise.
import { CS } from './i18n-cs.js';

export const LANGS = ['en', 'cs'];
export const LANG_KEY = 'hotspots.lang';

/** 'cs' | 'en' | null for one BCP 47 tag ('cs-CZ', 'sk', 'en-GB'). */
function langOf(tag) {
  const p = String(tag || '').toLowerCase().split(/[-_]/)[0];
  return p === 'cs' || p === 'sk' ? 'cs' : p === 'en' ? 'en' : null;
}

/** The UI language: ?lang= (cs / en), then a stored choice, then the first browser language we support. */
export function detectLang({ search = '', stored = null, languages = [] } = {}) {
  const q = langOf(new URLSearchParams(search || '').get('lang'));
  if (q) return q;
  if (LANGS.includes(stored)) return stored;
  for (const l of languages || []) { const x = langOf(l); if (x) return x; }
  return 'en';
}

/** The page to reload after an EN | CS switch (js/ui/lang-toggle.js): the same URL without ?lang= (the choice is
 *  stored), or with ?lang=<l> when storage is off. */
export function langSwitchUrl(href, l, stored = true) {
  const u = new URL(href);
  if (stored) u.searchParams.delete('lang');
  else u.searchParams.set('lang', l);
  return u.href;
}

/** Fill {name} placeholders; unknown names stay as they are. */
export function format(str, vars) {
  if (!vars) return str;
  return str.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));
}

/** Czech plural form index: 0 one (1), 1 few (2 to 4), 2 many (0, 5+, fractions). */
export function csPlural(n) {
  const a = Math.abs(n);
  if (!Number.isInteger(a)) return 2;
  return a === 1 ? 0 : a >= 2 && a <= 4 ? 1 : 2;
}

export let lang = 'en';
export function setLang(l) {
  lang = LANGS.includes(l) ? l : 'en';
  if (typeof document !== 'undefined') document.documentElement.lang = lang;
  return lang;
}

/** Translated text for an English string. */
export function t(en, vars) {
  const s = lang === 'cs' ? CS[en] : null;
  return format(typeof s === 'string' ? s : Array.isArray(s) ? s[2] : en, vars);
}

/** Count text: English one / other by n; Czech from the dictionary's [one, few, many] under the `one` key.
 *  {n} in the text is the count. */
export function tn(n, one, other, vars) {
  const v = { n, ...vars };
  if (lang === 'cs') {
    const s = CS[one];
    if (Array.isArray(s)) return format(s[csPlural(n)], v);
    if (typeof s === 'string') return format(s, v);
  }
  return format(n === 1 ? one : other, v);
}

const ATTRS = ['title', 'aria-label', 'placeholder', 'alt'];
const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE']);

/** Translate a static DOM subtree in place (text nodes and ATTRS). English: nothing to do. */
export function localizeDom(root = globalThis.document) {
  if (lang === 'en' || !root) return;
  const doc = root.ownerDocument || root;
  const tr = (s) => {
    const k = s.replace(/\s+/g, ' ').trim();
    const v = k && CS[k];
    if (typeof v !== 'string') return null;
    const lead = s.match(/^\s*/)[0], trail = s.match(/\s*$/)[0];
    return lead + v + trail;
  };
  const skip = (e) => !!e?.closest?.('[translate="no"]') || SKIP.has(e?.tagName);
  const w = doc.createTreeWalker(root, 4 /* SHOW_TEXT */);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (skip(n.parentElement)) continue;
    const v = tr(n.nodeValue);
    if (v != null) n.nodeValue = v;
  }
  const els = root.querySelectorAll ? root.querySelectorAll(ATTRS.map((a) => `[${a}]`).join(',')) : [];
  for (const e of els) {
    if (skip(e)) continue;
    for (const a of ATTRS) {
      const v = e.hasAttribute(a) ? tr(e.getAttribute(a)) : null;
      if (v != null) e.setAttribute(a, v);
    }
  }
}

// Browser: pick the language once per page, remember an explicit ?lang=, translate the page's static HTML.
if (typeof document !== 'undefined' && typeof location !== 'undefined' && typeof navigator !== 'undefined') {
  let stored = null;
  const q = new URLSearchParams(location.search).get('lang');
  try {
    if (langOf(q)) localStorage.setItem(LANG_KEY, langOf(q));
    else if (q === 'auto') localStorage.removeItem(LANG_KEY);
    stored = localStorage.getItem(LANG_KEY);
  } catch { /* storage off */ }
  setLang(detectLang({ search: location.search, stored, languages: navigator.languages?.length ? navigator.languages : [navigator.language] }));
  localizeDom(document);
}
