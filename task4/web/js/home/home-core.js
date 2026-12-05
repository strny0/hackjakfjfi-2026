// The home page (home.html, js/home/home.js) without the DOM (node tests): the four steps a visitor goes through
// (Import a dataset -> find the zone -> open it in AR -> share it), the zone list, the links of one zone, the import
// form's checks and fields, and the guided tour. Everything a judge needs is on this one page; the full site
// management (dig sessions, readings, admin) stays on manage.html, behind "Advanced".
import { t, tn } from '../i18n/i18n.js';
import {
  filterSites, siteShareUrl, siteViewLinks, checkDatasetFiles, presetPlacement, PLACEMENT_PRESETS, wizardFields,
  validateWizard, jobView,
} from '../manage/manage-sites.js';
import { chooserUrl, arHref } from '../share/open-core.js';

/** The flow, in order. The step strip at the top shows them; the current one is lit (currentStep). */
export const STEPS = [
  { id: 'import', n: 1, title: t('Import the survey'), sub: t('Dataset.zip as handed out') },
  { id: 'zone', n: 2, title: t('Find the zone'), sub: t('On the map, with its hotspots') },
  { id: 'ar', n: 3, title: t('Open it in AR'), sub: t('Phone: on site. Computer: 3D') },
  { id: 'share', n: 4, title: t('Share it'), sub: t('QR code or link for the crew') },
];

/**
 * The step to light: import until this device has a zone of its own, then zone until one is picked, then ar; share
 * once the share dialog was opened for the picked zone. sites: shapeSites rows; picked: the zone id or null.
 */
export function currentStep(sites, picked, shared = false) {
  if (!sites.some((s) => s.mine || s.shared)) return picked ? (shared ? 'share' : 'ar') : 'import';
  if (!picked) return 'zone';
  return shared ? 'share' : 'ar';
}

/** Kind of a zone for its badge: 'mine' (uploaded here), 'shared' (joined with a link), 'example' (built in). */
export const zoneKind = (s) => (s.mine ? 'mine' : s.shared ? 'shared' : s.builtin ? 'example' : 'other');

const STATE_TEXT = { queued: 'Waiting…', running: 'Analysing…', done: 'Ready', failed: 'Failed' };

/**
 * Rows of the zone list: this device's zones (uploaded or shared with it) first, newest first as shapeSites sorts
 * them, then the examples (the built-in data at its named places), then uploads by others. Each row: {id, name, kind,
 * ready, state, status}.
 */
export function zoneRows(sites) {
  const order = { mine: 0, shared: 1, example: 2, other: 3 };
  return filterSites(sites, 'all')
    .map((s, i) => ({ s, i, k: zoneKind(s) }))
    .sort((a, b) => order[a.k] - order[b.k] || a.i - b.i)
    .map(({ s, k }) => ({
      id: s.id, name: s.name, kind: k, ready: !!s.ready, state: s.state,
      status: k === 'example' ? t('Example') : t(STATE_TEXT[s.state] || 'Unknown'),
    }));
}

/**
 * Links of a ready zone. pageHref: this page's URL (absolute).
 *   open:  the landing page a phone gets from the QR code (open.html): AR on site on a phone with AR, otherwise the
 *          3D tabletop, so "Open in AR" does the right thing on any device
 *   ar:    straight into AR on site (the start page's launch screen, ?mode=ar), for a device that has WebXR AR
 *   view3d: the simulator's tabletop on this computer (new tab), with the site's 3D photo scan when it has one
 *   share: the plain link (the dialog asks the server for the one carrying the share key)
 */
export function zoneLinks(site, pageHref, { scan = false } = {}) {
  const share = siteShareUrl(site, pageHref);
  const v = new URL(siteViewLinks(site, pageHref).view);
  v.searchParams.set('view', 'tabletop');
  if (scan) v.searchParams.set('splat', '1'); // the site's Gaussian-splat photo scan on, with the dose painted on it
  const open = chooserUrl(share, pageHref);
  return { open, ar: new URL(arHref(new URL(open).search), new URL('./', pageHref)).href, view3d: v.href, share: open };
}

/** {count, peak (µSv/h or null), nuclides: ['Co-60', …]} of a hotspots GeoJSON. */
export function hotspotSummary(fc) {
  const fs = Array.isArray(fc?.features) ? fc.features : [];
  const peaks = fs.map((f) => Number(f?.properties?.peak_uSv_h)).filter(Number.isFinite);
  const nucl = [...new Set(fs.map((f) => f?.properties?.nuclide || f?.properties?.label).filter((x) => typeof x === 'string' && x))];
  return { count: fs.length, peak: peaks.length ? Math.max(...peaks) : null, nuclides: nucl };
}

/** "3 hotspots · peak 49.6 µSv/h · Co-60, Cs-137" (or "No hotspots found"). */
export function summaryText(s) {
  if (!s) return '';
  if (!s.count) return t('No hotspots found');
  const peak = s.peak == null ? '' : ` · ${t('peak {v} µSv/h', { v: s.peak >= 10 ? s.peak.toFixed(1) : s.peak.toFixed(2) })}`;
  return `${tn(s.count, '{n} hotspot', '{n} hotspots')}${peak}${s.nuclides.length ? ` · ${s.nuclides.join(', ')}` : ''}`;
}

// ---------------------------------------------------------------- import (2 steps: files, then where)

/** Where a new zone can go: the placement presets, then "pick on the map". */
export const PLACES = [
  ...PLACEMENT_PRESETS.filter((p) => p.id !== 'custom').map((p) => ({ id: p.id, name: p.name, hint: p.hint })),
  { id: 'map', name: t('Pick a spot on the map'), hint: t('Click the map where the middle of the survey area should be.') },
];

/** A zone name from the uploaded file: "Dataset (2).zip" -> "Dataset", "" for none. */
export function nameFromFiles(files) {
  const f = [...(files || [])][0];
  if (!f?.name) return '';
  return String(f.name).replace(/\.[a-z0-9]+$/i, '').replace(/\s*\(\d+\)$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 60);
}

/**
 * The form after step 1 (files + name) or step 2 (place): {ok, error}. v: {files, name, place, lat, lon} (lat / lon
 * only for place 'map', picked on the map).
 */
export function checkImport(step, v) {
  if (step === 1) {
    const d = checkDatasetFiles(v.files, 'auto');
    if (!d.ok) return { ok: false, error: d.error };
    const n = validateWizard('name', { name: v.name });
    return n.ok ? { ok: true, error: '' } : { ok: false, error: n.errors.name };
  }
  if (!PLACES.some((p) => p.id === v.place)) return { ok: false, error: t('Choose where to show the zone.') };
  if (v.place === 'map' && !(Number.isFinite(v.lat) && Number.isFinite(v.lon))) return { ok: false, error: t('Click the map to pick the spot.') };
  return { ok: true, error: '' };
}

/** The wizard form values (manage-sites wizardFields) of the 2-step form; builtin: the built-in results manifest. */
export function importValues(v, builtin = null) {
  const p = v.place === 'map'
    ? { lat: String(v.lat), lon: String(v.lon), rotation: '0', landmarks: [] }
    : presetPlacement(v.place, builtin) || { lat: '', lon: '', rotation: '0', landmarks: [] };
  return { files: v.files, kind: 'auto', name: String(v.name || '').trim(), lat: p.lat, lon: p.lon, rotation: p.rotation,
    landmarks: p.landmarks || [], crs: '', nuclides: '' };
}

/** POST /api/sites fields of the 2-step form. */
export const importFields = (v, builtin = null) => wizardFields(importValues(v, builtin));

/** Where the import is: 'upload' | 'analyse' | 'done' | 'failed', and a sentence for it. job: GET /api/sites/<id>/job. */
export function importStage(job) {
  const j = jobView(job);
  if (j.state === 'done') return { stage: 'done', text: t('Ready. The hotspots, isolines and dose map are on the map.') };
  if (j.state === 'failed') return { stage: 'failed', text: j.label };
  return { stage: 'analyse', text: j.state === 'queued' ? t('Waiting for its turn…') : t('Finding the hotspots, isolines and nuclides…') };
}

// ---------------------------------------------------------------- guided tour

/** The tour: one card per step, each pointing at the control that does it (data-tour on the element). */
export const TOUR = [
  { target: 'import', title: t('1 · Import the survey'), text: t('Upload Dataset.zip as it was handed out (or its GeoTIFF / CSV). Pick where the zone should be shown, for example right here in Dejvice. The server finds the hotspots in about 10 seconds.') },
  { target: 'zones', title: t('2 · Find the zone'), text: t('Every zone is listed here and outlined on the map. Click one to zoom to it and see its hotspots. The examples are the hackathon data placed at known spots.') },
  { target: 'open', title: t('3 · Open it in AR'), text: t('On a phone at the site: the dose map, isolines and hotspots drawn on the ground through the camera. On a computer: the same in a 3D tabletop view.') },
  { target: 'view3d', title: t('3D preview'), text: t('The phone\'s view on this screen: orbit the site on a table, zoom in to walk it.') },
  { target: 'share', title: t('4 · Share it'), text: t('A QR code and a link. Whoever scans it opens this zone in AR on their phone. No login, no install.') },
];

export const TOUR_KEY = 'hotspots.home.toured';
