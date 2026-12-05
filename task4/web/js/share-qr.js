// Share a site's or a session's QR code: download it (PNG / SVG), hand it to the device's share sheet (the image plus
// the link where the browser can share files, else the link), an email draft, or copy the link. The QR image is the
// server's /api/sites/{id}/qr.svg or /api/sessions/{id}/qr.svg (it encodes the open.html chooser link).
//
// The pure helpers (qrFilename, mailtoHref, shareMessage, withWhiteBackground) need no DOM (node tests).
//
// navigator.share needs the tap's user activation, which an await on a fetch can use up (iOS Safari): render the
// file when the share dialog opens (makeQrFile) and pass it to shareQr from the tap.
import { t } from './i18n.js';

const PNG_PX = 1024;

/** File name for the QR image: "hotspots-<slug of name>-qr.<ext>". */
export function qrFilename(name, ext = 'png') {
  const slug = String(name ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return `hotspots-${slug ? `${slug}-` : ''}qr.${ext}`;
}

/** Subject and text of a share: {subject, text}; name is the site's or the session's name. */
export function shareMessage(name) {
  const n = String(name ?? '').trim();
  return {
    subject: n ? t('Hotspots AR: {name}', { name: n }) : t('Hotspots AR'),
    text: n ? t('Open {name} in Hotspots AR: walk the site in AR, or place the 3D map on a table.', { name: n })
      : t('Open the site in Hotspots AR: walk the site in AR, or place the 3D map on a table.'),
  };
}

/** mailto: link with the subject and the text, the link on its own line (encodeURIComponent: a "+" would show). */
export function mailtoHref({ url, name = '', to = '' }) {
  const { subject, text } = shareMessage(name);
  const body = `${text}\n\n${url}\n`;
  return `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/** The server's QR SVG has no background (dark modules on transparent): give it a white one so it scans anywhere. */
export function withWhiteBackground(svgText) {
  const s = String(svgText);
  if (/data-qr-bg/.test(s)) return s;
  return s.replace(/<svg\b[^>]*>/, (open) => `${open}<rect data-qr-bg="" width="100%" height="100%" fill="#fff"/>`);
}

/** The QR SVG text (white background). */
export async function fetchQrSvg(svgUrl) {
  const r = await fetch(svgUrl, { cache: 'no-store' });
  if (!r.ok) throw new Error(`QR: HTTP ${r.status}`);
  return withWhiteBackground(await r.text());
}

/** PNG of the QR (px square, white), with an optional label line under it (the site's name). */
export async function qrPngBlob(svgText, { px = PNG_PX, label = '' } = {}) {
  const url = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('QR: SVG did not render')); img.src = url; });
    const pad = Math.round(px * 0.04), lab = label ? Math.round(px * 0.1) : 0;
    const c = document.createElement('canvas');
    c.width = px; c.height = px + lab;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.imageSmoothingEnabled = false;
    g.drawImage(img, pad, pad, px - 2 * pad, px - 2 * pad);
    if (label) {
      g.fillStyle = '#12161c'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = `600 ${Math.round(lab * 0.42)}px system-ui, -apple-system, "Segoe UI", sans-serif`;
      g.fillText(String(label).slice(0, 48), px / 2, px - pad / 2 + lab / 2, px - 2 * pad);
    }
    return await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('QR: PNG failed'))), 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The QR as a File for the share sheet / download: {svgUrl | svgText, name, format: 'png' | 'svg'}. */
export async function makeQrFile({ svgUrl = null, svgText = null, name = '', format = 'png' }) {
  const svg = svgText ? withWhiteBackground(svgText) : await fetchQrSvg(svgUrl);
  const blob = format === 'svg' ? new Blob([svg], { type: 'image/svg+xml' }) : await qrPngBlob(svg, { label: name });
  return new File([blob], qrFilename(name, format), { type: blob.type });
}

/** Save a Blob / File under its name (an <a download> click). */
export function downloadFile(file, filename = file.name) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: filename || 'qr' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/** Download the QR: {svgUrl | svgText, name, format: 'png' | 'svg'}. */
export async function downloadQr(opts) {
  const file = await makeQrFile(opts);
  downloadFile(file);
  return file;
}

/** Copy the link; true when it reached the clipboard. */
export async function copyLink(url) {
  try {
    await navigator.clipboard.writeText(url);
    return true;
  } catch {
    const ta = Object.assign(document.createElement('textarea'), { value: url });
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* no clipboard */ }
    ta.remove();
    return ok;
  }
}

/** What the share sheet can take here: {share, files} (files: a QR image File passes canShare). */
export function shareSupport(file = null, nav = globalThis.navigator) {
  const share = typeof nav?.share === 'function';
  let files = false;
  if (share && file && typeof nav.canShare === 'function') {
    try { files = nav.canShare({ files: [file] }); } catch { files = false; }
  }
  return { share, files };
}

/**
 * The device's share sheet: the QR image with the text and link where files can be shared, else the link alone,
 * else (no share sheet) the link copied. Call it from the tap with a file made beforehand (makeQrFile).
 * Returns 'file' | 'link' | 'copied' | 'cancelled' | 'failed'.
 */
export async function shareQr({ url, name = '', file = null }) {
  const { subject, text } = shareMessage(name);
  const { share, files } = shareSupport(file);
  if (!share) return (await copyLink(url)) ? 'copied' : 'failed';
  try {
    // With files, some share targets drop `url`: the link goes into the text as well.
    if (files) await navigator.share({ files: [file], title: subject, text: `${text}\n${url}` });
    else await navigator.share({ title: subject, text, url });
    return files ? 'file' : 'link';
  } catch (e) {
    if (e?.name === 'AbortError') return 'cancelled';
    if (files) {   // the file share failed (e.g. the target refused it): the link alone
      try { await navigator.share({ title: subject, text, url }); return 'link'; } catch (e2) { if (e2?.name === 'AbortError') return 'cancelled'; }
    }
    return (await copyLink(url)) ? 'copied' : 'failed';
  }
}

/** Open an email draft with the link (a mailto: navigation). */
export function emailLink({ url, name = '', to = '' }) {
  location.href = mailtoHref({ url, name, to });
}
