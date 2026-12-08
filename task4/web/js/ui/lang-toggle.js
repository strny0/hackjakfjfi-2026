// EN | CS switch (start page, manage.html, open.html): fills every .lang-tog. A click stores the choice the way
// ?lang= does (js/i18n/i18n.js LANG_KEY) and reloads the page with its other URL parameters, without ?lang=.
import { LANG_KEY, LANGS, lang, langSwitchUrl, t } from '../i18n/i18n.js';

const NAMES = { en: 'English', cs: 'Čeština' };

function choose(l) {
  if (l === lang) return;
  let stored = false;
  try { localStorage.setItem(LANG_KEY, l); stored = true; } catch { /* storage off: ?lang= instead */ }
  location.replace(langSwitchUrl(location.href, l, stored));
}

for (const box of document.querySelectorAll('.lang-tog')) {
  box.setAttribute('translate', 'no');
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', t('Language'));
  box.replaceChildren(...LANGS.map((l) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.lang = l;
    b.textContent = l.toUpperCase();
    b.title = NAMES[l];
    b.setAttribute('aria-pressed', String(l === lang));
    b.onclick = () => choose(l);
    return b;
  }));
}
