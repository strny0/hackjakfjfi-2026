// manage.html share dialogs (a site's or a session's QR code and links) and the deliverables export of a site.
import { el } from '../ui/glass.js';
import { t, tn } from '../i18n/i18n.js';
import { apiHeaders } from '../share/identity.js';
import { operatorLink, managerLink, fetchOperatorKey } from '../share/session-edit.js';
import { track } from '../share/analytics.js';
import { copyLink, downloadFile, emailLink, makeQrFile, shareQr, shareSupport } from '../share/share-qr.js';
import { chooserUrl } from '../share/open-core.js';
import { siteShareUrl, deliverablesZipUrl, deliverablesView, deliverablesRunUrl, exportRunView } from './manage-sites.js';
import { showDialog, hideDialog, adminToken, button, field, uploadedSite } from './manage-app.js';

/** QR actions of a share dialog: Copy link, Share…, Download QR (PNG), Email. set(url, svgUrl) makes the PNG at once:
 *  making it on the tap would spend the user activation the share sheet needs (iOS Safari). */
function qrActions(name) {
  let url = '', svgUrl = '', file = null, made = null;
  const flash = (btn, text, label) => { btn.textContent = text; setTimeout(() => { btn.textContent = label; }, 1600); };
  const copyBtn = button(t('Copy link'), async () => flash(copyBtn, (await copyLink(url)) ? t('Copied') : t('Select and copy the text'), t('Copy link')), 'btn btn-primary');
  const shareBtn = button(t('Share…'), async () => {
    const r = await shareQr({ url, name, file });
    if (r === 'copied') flash(shareBtn, t('Link copied'), t('Share…'));
    else if (r === 'failed') flash(shareBtn, t('Could not share'), t('Share…'));
  }, 'btn', { hidden: !shareSupport().share, title: t('The device\'s share sheet: the QR image and the link') });
  const dlBtn = button(t('Download QR (PNG)'), async () => {
    try { downloadFile(file || await made); } catch { flash(dlBtn, t('No QR image from this server'), t('Download QR (PNG)')); }
  });
  const mailBtn = button(t('Email'), () => emailLink({ url, name }), 'btn', { title: t('An email draft with the link') });
  const btns = [copyBtn, shareBtn, dlBtn, mailBtn];
  // greyed out until the link is final (its key fetched), so nobody copies a link without it
  let wantFocus = false;
  const ready = (on) => {
    for (const b of btns) b.disabled = !on;
    if (on && wantFocus) { wantFocus = false; copyBtn.focus(); }
  };
  ready(false);
  return {
    row: el('div', { className: 'btn-row share-acts' }, ...btns),
    focus: () => { if (copyBtn.disabled) wantFocus = true; else copyBtn.focus(); },
    ready,
    set(u, qr) {
      url = u;
      if (qr === svgUrl) return;
      svgUrl = qr; file = null;
      made = makeQrFile({ svgUrl: qr, name, format: 'png' });
      made.then((f) => { if (svgUrl === qr) file = f; }, () => {});
    },
  };
}

/** Share dialog of site x: the QR code of its chooser link (open.html), with the site's share key on the uploader's
 *  device (view and edit), else the plain link (view only). back: what closing it returns to (the New site wizard). */
export function shareSite(x, { back = null } = {}) {
  const originIn = el('input', { type: 'text', value: location.origin, 'aria-label': t('Address the phone uses') });
  const img = el('img', { alt: t('QR code: {name} in Hotspots AR', { name: x.name }), width: 240, height: 240 });
  const link = el('code', { className: 'share-link' });
  const note = el('p', { className: 'muted small share-note' });
  const acts = qrActions(x.name);
  const id = encodeURIComponent(x.id);
  let token = 0;
  const refresh = async () => {
    const my = ++token, o = originIn.value.trim().replace(/\/+$/, '');
    acts.ready(false);
    let url = chooserUrl(siteShareUrl(x, `${o}${location.pathname}`)), qr = `/api/sites/${id}/qr.svg`;
    if (!x.builtin) {
      try {
        const r = await fetch(`/api/sites/${id}/share?origin=${encodeURIComponent(o)}`, { headers: apiHeaders(), cache: 'no-store' });
        if (r.ok) { const j = await r.json(); url = j.url || url; qr = j.qr || qr; }
      } catch { /* offline: the plain link */ }
    }
    if (my !== token) return;
    const src = `${qr}${qr.includes('?') ? '&' : '?'}origin=${encodeURIComponent(o)}`;
    link.textContent = url;
    img.src = src;
    acts.set(url, src);
    acts.ready(true);
    const key = /[?&]key=/.test(url);
    note.textContent = x.builtin ? '' : key
      ? t('The link carries the site\'s share key: a device that opens it gets the site in its list and can view and edit it.')
      : t('This link lets others view the site. Only the device that uploaded it can share it for editing.');
  };
  originIn.addEventListener('change', refresh);
  img.addEventListener('error', () => { img.replaceWith(el('p', { className: 'muted small', textContent: t('No QR code from this server: copy the link instead.') })); }, { once: true });
  refresh();
  const box = el('div', { className: 'dlg glass share-site', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('Share {name}', { name: x.name }) },
    el('h2', { textContent: t('Share “{name}”', { name: x.name }) }),
    el('p', { className: 'muted', textContent: t('Scan with another phone, or send the link or the QR image. It opens the site: AR on site, a tabletop view, or site management. No login, no install.') }),
    el('div', { className: 'qr' }, img, link),
    note,
    acts.row,
    el('div', { className: 'btn-row' }, button(back ? t('Back') : t('Close'), hideDialog)),
    field(t('Phone opens (change to the LAN or public address)'), originIn));
  showDialog(box, { onClose: back, stack: !!back }); // Back, Esc and a click outside all return there
  acts.focus();
}

// export a site's assignment deliverables: a fresh pipeline run (hotspots/server/deliverables.py), then the zip
export async function exportSite(x) {
  const status = el('div', { className: 'wz-plan small' }, el('p', { className: 'muted', textContent: t('Reading the file list…') }));
  const body = el('div', { className: 'wz-plan small' });
  // a button, not a styled link (no underline); the server sends the zip as an attachment
  const dl = button(t('Download zip'), () => el('a', { href: deliverablesZipUrl(x), download: `${x.id}-deliverables.zip` }).click(), 'btn btn-primary', { disabled: true });
  const box = el('div', { className: 'dlg glass', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('Export deliverables') },
    el('h2', { textContent: t('Export deliverables of “{name}”', { name: x.name }) }),
    el('p', { className: 'muted', textContent: t('The pipeline runs for this site and writes the files the assignment asks for, with its names and folders (results/, results/maps/), and a README.txt. Original coordinates: GeoJSON in WGS 84, GeoTIFF in the survey’s coordinate system.') }),
    status, body,
    el('div', { className: 'btn-row' }, dl, button(t('Close'), hideDialog)));
  showDialog(box);
  dl.focus();
  const open = () => box.isConnected;
  const list = (rows) => el('ul', {}, ...rows.map((f) => el('li', {}, el('strong', { textContent: f.path }), ` · ${f.level} · ${f.text}`)));
  const detail = async (r) => (await r.json().catch(() => null))?.detail || `HTTP ${r.status}`;
  const say = (text, log = '', busy = false) => status.replaceChildren(...[
    el('p', { className: 'muted', textContent: text }),
    busy ? el('div', { className: 'wz-bar' }, el('i')) : null,
    log ? el('pre', { className: 'wz-log', textContent: log }) : null].filter(Boolean));
  // the file list (the fresh run's, else what the site had); the zip only when it holds a file
  async function showFiles(prefix = null) {
    try {
      const r = await fetch(`/api/sites/${encodeURIComponent(x.id)}/deliverables`, { cache: 'no-store' });
      if (!r.ok) throw new Error(await detail(r));
      const j = await r.json(), v = deliverablesView(j);
      if (!open()) return j;
      body.replaceChildren(...[prefix ? el('p', { className: 'muted', textContent: prefix }) : null,
        el('p', { className: 'muted', textContent: tn(v.files.length, 'In the zip: {n} file and README.txt', 'In the zip: {n} files and README.txt') }),
        list(v.files),
        ...(v.missing.length ? [el('p', { className: 'muted', textContent: t('Not available here, and why:') }), list(v.missing)] : [])].filter(Boolean));
      dl.disabled = !v.files.length;
      return j;
    } catch (e) {
      if (open()) body.replaceChildren(el('p', { className: 'muted', textContent: t('Could not read the file list: {msg}', { msg: e.message }) }));
      return null;
    }
  }
  const first = await showFiles();
  if (!open() || !first) return;
  if (first.runnable === false) { say(t('Results-only import: there is no analysis to run. The zip holds the uploaded layers as converted.')); return; }
  body.replaceChildren(); dl.disabled = true; // the list comes back with the fresh run
  if (!exportRunView(first.run).active) { // else: a run is on its way already, follow it
    say(t('Starting the pipeline…'), '', true);
    const token = adminToken();
    try {
      const r = await fetch(deliverablesRunUrl(x), { method: 'POST', headers: { ...apiHeaders(), ...(token ? { 'X-Hotspots-Admin': token } : {}) } });
      if (!r.ok) throw new Error(await detail(r));
    } catch (e) {
      if (!open()) return;
      say(t('The pipeline could not be started: {msg}', { msg: e.message }));
      await showFiles(t('The deliverables from before:'));
      return;
    }
  }
  for (;;) { // the run's progress, as the New site wizard shows a job
    let v;
    try {
      const r = await fetch(deliverablesRunUrl(x), { cache: 'no-store' });
      if (!r.ok) throw new Error(await detail(r));
      v = exportRunView(await r.json());
    } catch (e) { v = { label: t('Job status not reachable ({msg}); retrying…', { msg: e.message }), log: '', active: true }; }
    if (!open()) return;
    say(v.label, v.log, !v.finished);
    if (v.finished || !v.state) {
      await showFiles(v.failed ? t('The deliverables from before:') : null);
      return;
    }
    await new Promise((res) => setTimeout(res, 2000));
  }
}

export function openShare(c) {
  const { id, key, s } = c;
  const name = s.title || t('Session');
  const originIn = el('input', { type: 'text', value: location.origin, 'aria-label': t('Address the phone uses') });
  const img = el('img', { alt: t('QR code: operator link'), width: 260, height: 260 });
  const link = el('code', { className: 'share-link' });
  const acts = qrActions(name);
  const mlink = el('code', { className: 'share-link' });
  const mcopy = button(t('Copy manager link'), null);
  const loc = () => ({ origin: originIn.value.trim().replace(/\/+$/, ''), pathname: location.pathname });
  let opKey = null;   // the operator key (lets the crew's phones report progress), fetched below
  const refresh = () => {
    const o = loc();
    // the edit key (?key=) makes the server put the operator key in the QR code
    const src = `/api/sessions/${id}/qr.svg?origin=${encodeURIComponent(o.origin)}${key ? `&key=${encodeURIComponent(key)}` : ''}`;
    img.src = src;
    const up = uploadedSite(s);
    // the QR code's link: the chooser page (open.html) with the operator link's query
    link.textContent = chooserUrl(operatorLink(id, o, opKey) + (up ? `&results=${encodeURIComponent(up.resultsUrl)}` : ''));
    acts.set(link.textContent, src);
    mlink.textContent = managerLink(id, key, o);
  };
  mcopy.addEventListener('click', async () => {
    mcopy.textContent = (await copyLink(mlink.textContent)) ? t('Copied') : t('Select and copy the text');
    setTimeout(() => { mcopy.textContent = t('Copy manager link'); }, 1500);
  });
  originIn.addEventListener('change', refresh);
  refresh();
  fetchOperatorKey(id, key).then((k) => { if (k) { opKey = k; refresh(); } acts.ready(true); });
  track('share_open', { session: id });
  const box = el('div', { className: 'dlg glass share-site', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('Share session') },
    el('h2', { textContent: t('Share “{name}”', { name }) }),
    el('p', { className: 'muted', textContent: t('The crew scans this with the phone camera. Operators see the plan and report progress; they cannot change it.') }),
    el('div', { className: 'qr' }, img, link),
    acts.row,
    el('div', { className: 'btn-row' }, button(t('Close'), hideDialog)),
    field(t('Phone opens (change to the LAN or public address)'), originIn),
    el('details', { className: 'disclosure inner mgr' }, el('summary', { textContent: t('Manager link (can edit)') }),
      el('div', { className: 'group' },
        el('p', { className: 'warn', textContent: t('Anyone with this link can change or delete the session. Send it only to another manager, never to the crew.') }),
        mlink, mcopy)));
  showDialog(box);
  acts.focus();
}
