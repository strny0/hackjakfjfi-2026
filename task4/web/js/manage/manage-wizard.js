// "+ New site" wizard (manage.html): files (survey data for the pipeline, or finished results) -> name -> placement
// (+ CSV coordinate system, nuclides) -> admin token and Run, then the job's progress (GET /api/sites/{id}/job every
// 2 s) and, when done, "Open in AR" / "Share" / "Plan a session". Next to the files: where the site goes (placement
// presets, manage-sites.js PLACEMENT_PRESETS) and the area video for a splat (not available yet). Server: POST /api/sites (multipart files[] + fields, header
// X-Hotspots-Admin), hotspots/sites.py. Checks: manage-sites.js.
import { el } from '../glass.js';
import {
  WIZARD_STEPS, FORMATS, ADMIN_TOKEN_KEY, validateWizard, checkDatasetFiles, wizardFields, jobView, siteArLink, planReport,
  PLACEMENT_PRESETS, presetPlacement,
} from './manage-sites.js';
import { t, tn } from '../i18n/i18n.js';
import { apiHeaders } from '../share/identity.js';

const button = (text, onclick, cls = 'btn') => el('button', { type: 'button', className: cls, textContent: text, onclick });
const field = (label, input, hint) => el('label', { className: 'field' }, el('span', { textContent: label }), input, hint ? el('small', { className: 'muted', textContent: hint }) : null);
const mb = (n) => `${(n / 1048576).toFixed(n < 10 * 1048576 ? 1 : 0)} MB`;

/** POST with upload progress (XMLHttpRequest: fetch has none). -> {status, ok, json()} like a fetch Response. */
function postWithProgress(url, body, headers, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', url);
    for (const [k, h] of Object.entries(headers)) x.setRequestHeader(k, h);
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded, e.total); };
    x.onload = () => resolve({ status: x.status, ok: x.status >= 200 && x.status < 300, json: async () => JSON.parse(x.responseText) });
    x.onerror = () => reject(new Error(t('the upload failed (network error)')));
    x.send(body);
  });
}

/**
 * o: {show(box), close(), pickOnMap(): Promise<{lat, lon} | null>, defaults: {lat, lon} (map centre, a hint only),
 *     server: GET /api/sites body or null ({creation_enabled, nuclides}), jobId (show this site's job only),
 *     plan: that site's GET /api/sites entry ({kind, files}: the recognised-files report),
 *     onCreated(id, upload reply | undefined), onOpenSite(id), onPlanSession(id), onShare(id), onPreview({lat, lon, landmarks} | null): show where
 *     the new site goes on the map, builtin: the built-in results manifest (its ntk placement preset), fetch?, storage? (sessionStorage)}
 */
export function openSiteWizard(o) {
  const doFetch = o.fetch || ((...a) => globalThis.fetch(...a));
  const store = o.storage || globalThis.sessionStorage;
  let token = '';
  try { token = store.getItem(ADMIN_TOKEN_KEY) || ''; } catch { /* storage off */ }
  const start = presetPlacement('ntk', o.builtin); // the wizard starts on the NTK forecourt placement
  const v = { files: [], kind: 'auto', name: '', lat: start.lat, lon: start.lon, rotation: start.rotation, crs: '', nuclides: '', token,
    preset: 'ntk', landmarks: start.landmarks };
  let splatNote = false;
  let step = 0, pollTimer = null, closed = false, plan = planReport(o.plan); // what the server recognised per file

  // inputs (kept across steps)
  const fileIn = el('input', { type: 'file', multiple: true, accept: '.zip,.tif,.tiff,.csv,.txt,.geojson,.json,.kml,.kmz' });
  const fileList = el('ul', { className: 'wz-files muted small' });
  fileIn.addEventListener('change', () => { v.files = [...fileIn.files]; render(); });
  const name = el('input', { type: 'text', maxLength: 60, placeholder: t('e.g. Campus north field') });
  const lat = el('input', { type: 'number', step: 'any', placeholder: t('dataset\'s own'), value: v.lat });
  const lon = el('input', { type: 'number', step: 'any', placeholder: t('dataset\'s own'), value: v.lon });
  const rot = el('input', { type: 'number', step: 'any', value: v.rotation });
  const presetSel = el('select', { 'aria-label': t('Place the site at') }, ...PLACEMENT_PRESETS.map((p) => new Option(p.name, p.id)));
  presetSel.value = v.preset;
  const preview = () => o.onPreview?.(v.lat !== '' && v.lon !== '' && Number.isFinite(Number(v.lat)) && Number.isFinite(Number(v.lon))
    ? { lat: Number(v.lat), lon: Number(v.lon), landmarks: v.landmarks } : null);
  presetSel.addEventListener('change', () => {
    v.preset = presetSel.value;
    const p = presetPlacement(v.preset, o.builtin);
    if (p) { lat.value = p.lat; lon.value = p.lon; rot.value = p.rotation; v.landmarks = p.landmarks; sync(); }
    preview();
    render();
  });
  const custom = () => { // typed or picked by hand: the preset (and its landmarks) no longer applies
    if (v.preset === 'custom') return;
    v.preset = 'custom'; presetSel.value = 'custom'; v.landmarks = [];
  };
  const presetHint = () => PLACEMENT_PRESETS.find((p) => p.id === v.preset)?.hint || '';
  const known = Array.isArray(o.server?.nuclides) ? o.server.nuclides : [];
  const nucl = el('input', { type: 'text', placeholder: known.length ? t('blank: all ({list})', { list: known.join(', ') }) : t('optional, e.g. Cs-137, Co-60, Am-241') });
  const crs = el('input', { type: 'text', placeholder: 'EPSG:3045' });
  const kinds = [['auto', t('Detect from the files')], ['dataset', t('Survey data (run the pipeline)')], ['results', t('Finished results (no pipeline)')]];
  const kindSel = el('select', {}, ...kinds.map(([k, label]) => new Option(label, k)));
  kindSel.addEventListener('change', () => { v.kind = kindSel.value; render(); });
  const tok = el('input', { type: 'password', autocomplete: 'off', value: token, placeholder: 'HOTSPOTS_ADMIN_TOKEN' });
  const sync = () => {
    Object.assign(v, { name: name.value, lat: lat.value, lon: lon.value, rotation: rot.value, crs: crs.value, nuclides: nucl.value, token: tok.value });
  };
  for (const i of [name, lat, lon, rot, crs, nucl, tok]) i.addEventListener('input', () => { sync(); i.classList.remove('need'); });
  for (const i of [lat, lon, rot]) i.addEventListener('change', () => { custom(); sync(); preview(); });
  const placeBlock = () => el('div', { className: 'wz-place' },
    field(t('Place it at'), presetSel, presetHint()),
    v.lat !== '' && v.lon !== '' ? el('p', { className: 'muted small', textContent: `${t('Centre {lat}, {lon} · rotation {deg}°', { lat: Number(v.lat).toFixed(5), lon: Number(v.lon).toFixed(5), deg: Number(v.rotation) || 0 })}${v.landmarks.length ? tn(v.landmarks.length, ' · {n} landmarks', ' · {n} landmarks') : ''}${t('. Shown in orange on the map.')}` }) : null);
  const splatBlock = () => el('div', { className: 'wz-splat' },
    button(t('Upload area video for splat'), () => { splatNote = true; render(); }, 'btn btn-s'),
    el('p', { className: splatNote ? 'warn small' : 'muted small', textContent: `${splatNote ? t('Not available yet. ') : t('Optional, not available yet. ')}${t('A walk-around video of the area becomes a 3D scan (splat). The video needs GPS and compass data embedded: a splat can be made without them, but they are needed to match the splat to GPS coordinates.')}` }));

  const box = el('div', { className: 'dlg wz glass', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('New site') });
  const close = () => { closed = true; clearTimeout(pollTimer); o.onPreview?.(null); o.close(); };

  function stepper() {
    return el('ol', { className: 'wz-steps' }, ...WIZARD_STEPS.map((s, i) => el('li', { className: i === step ? 'on' : i < step ? 'done' : '', textContent: s.title })));
  }
  function errLine(errors, key, input) {
    if (input) input.classList.toggle('need', !!errors[key]);
    return errors[key] ? el('p', { className: 'err small', textContent: errors[key] }) : null;
  }
  function body(errors) {
    const id = WIZARD_STEPS[step].id;
    if (id === 'data') {
      const d = v.files.length ? checkDatasetFiles(v.files, v.kind) : null;
      fileList.replaceChildren(...v.files.map((f) => el('li', { textContent: `${f.name} · ${mb(f.size)}` })));
      const okText = {
        zip: t('Zip archive: the server looks inside (survey data or finished results) and reports what it found.'), pair: t('GeoTIFF + spectra CSV: the full pipeline.'),
        tif: t('GeoTIFF only: dose map, isolines and dose hotspots; no nuclide maps (they need the spectra CSV).'),
        csv: t('CSV only: the dose map is gridded from the CSV\'s H10 values.'), files: t('Finished results: converted for AR, no pipeline run.'),
      };
      return [
        el('p', { textContent: t('A site is made from one survey. Upload either kind:') }),
        el('ul', { className: 'wz-help small' },
          el('li', {}, el('strong', { textContent: t('Survey data') }), t(' (the server runs the hotspot pipeline): '), el('strong', { textContent: 'Dataset.zip' }),
            t(' as handed out, or its files: the '), el('strong', { textContent: 'GeoTIFF' }), t(' dose-rate map (.tif, values in '), el('strong', { textContent: 'Sv/h' }),
            ', ', el('strong', { textContent: 'EPSG:3045' }), t(' or any CRS with an EPSG code) and the '), el('strong', { textContent: t('spectra CSV') }),
            t(' (Hackathon_data.csv: X, Y, H10, spectrum). One of the two alone also works.')),
          el('li', {}, el('strong', { textContent: t('Finished results') }), t(' (no pipeline, shown as they are): GeoJSON (isolines, hotspots, per-nuclide maps), KML / KMZ, GeoTIFF rasters. Name a per-nuclide raster after its nuclide (Cs-137.tif). A lone GeoTIFF counts as survey data unless you pick “Finished results”.'))),
        field(t('Files (at most 300 MB)'), fileIn), fileList,
        placeBlock(),
        field(t('Kind'), kindSel),
        d?.ok ? el('p', { className: 'ok small', textContent: `${v.kind === 'auto' && d.form !== 'zip' ? (d.kind === 'results' ? t('Detected: finished results. ') : t('Detected: survey data. ')) : ''}${okText[d.form]}` }) : null,
        errLine(errors, 'files'),
        o.server && o.server.creation_enabled === false ? el('p', { className: 'warn small', textContent: t('Site creation is off on this server (HOTSPOTS_ADMIN_TOKEN is not set): Run will be refused.') }) : null,
        el('p', { className: 'muted small', textContent: t('Not here: {what}', { what: t(FORMATS.readings) }) }),
        splatBlock(),
      ];
    }
    if (id === 'name') return [field(t('Site name'), name, t('Shown in the site list and on the phones\' start screen.')), errLine(errors, 'name', name)];
    if (id === 'place') {
      const isResults = checkDatasetFiles(v.files, v.kind).kind === 'results';
      const hasCsv = !isResults && v.files.some((f) => /\.(csv|zip)$/i.test(f.name));
      const pick = button(t('Pick the centre on the map'), async () => {
        const p = await o.pickOnMap();
        if (closed) return;
        if (p) { lat.value = p.lat.toFixed(7); lon.value = p.lon.toFixed(7); custom(); sync(); preview(); }
        render();
      }, 'btn btn-s');
      return [
        el('p', { className: 'small', textContent: t('Where the site is shown in AR: the centre of the dataset goes to this point and the map turns by the rotation (clockwise, degrees). No scaling. Leave the position blank to keep the dataset\'s own coordinates.') }),
        field(t('Place it at'), presetSel, presetHint()),
        el('div', { className: 'grid2' }, field(t('Latitude'), lat), field(t('Longitude'), lon)),
        errLine(errors, 'lat', lat), errLine(errors, 'lon', lon),
        el('div', { className: 'pf-row' }, pick, o.defaults ? button(t('Use the map centre'), () => { lat.value = o.defaults.lat.toFixed(7); lon.value = o.defaults.lon.toFixed(7); custom(); sync(); preview(); render(); }, 'btn btn-s btn-quiet') : null),
        field(t('Rotation (°)'), rot), errLine(errors, 'rotation', rot),
        hasCsv ? field(t('Coordinate system of the CSV'), crs, t('EPSG code of its X / Y columns. Blank: EPSG:3045 (as in the hackathon data).')) : null, hasCsv ? errLine(errors, 'crs', crs) : null,
        isResults ? null : field(t('Nuclides to look for'), nucl, t('Optional, comma separated. Blank: all the pipeline knows.')), isResults ? null : errLine(errors, 'nuclides', nucl),
      ];
    }
    const kindText = () => {
      const c = checkDatasetFiles(v.files, v.kind);
      if (c.form === 'zip' && v.kind === 'auto') return t('detected by the server from the zip');
      return c.kind === 'results' ? t('Finished results (no pipeline)') : t('Survey data (pipeline run)');
    };
    const pos = v.lat !== '' && v.lon !== '' ? `${Number(v.lat).toFixed(5)}, ${Number(v.lon).toFixed(5)}` : t('the dataset\'s own coordinates');
    return [
      el('dl', { className: 'wz-sum small' },
        el('dt', { textContent: t('Files') }), el('dd', { textContent: v.files.map((f) => f.name).join(', ') }),
        el('dt', { textContent: t('Kind') }), el('dd', { textContent: kindText() }),
        el('dt', { textContent: t('Name') }), el('dd', { textContent: v.name.trim() }),
        el('dt', { textContent: t('Placement') }), el('dd', { textContent: `${t('{preset}: {pos} · rotation {deg}°', { preset: PLACEMENT_PRESETS.find((p) => p.id === v.preset)?.name || t('Custom'), pos, deg: Number(v.rotation) || 0 })}${v.landmarks.length && v.lat !== '' ? tn(v.landmarks.length, ' · {n} landmarks', ' · {n} landmarks') : ''}` }),
        el('dt', { textContent: t('Nuclides') }), el('dd', { textContent: v.nuclides.trim() || t('default') })),
      field(t('Admin token'), tok, t('The server\'s HOTSPOTS_ADMIN_TOKEN. Kept in this tab only (sessionStorage).')), errLine(errors, 'token', tok),
      el('p', { className: 'muted small', textContent: t('A pipeline run takes a few minutes; one site is processed at a time.') }),
    ];
  }
  function render(errors = {}) {
    if (closed) return;
    const last = step === WIZARD_STEPS.length - 1;
    const nav = el('div', { className: 'btn-row wz-nav' },
      button(t('Cancel'), close, 'btn btn-quiet'), el('span', { className: 'spacer' }),
      step ? button(t('Back'), () => { step--; render(); }) : null,
      button(t(last ? 'Run' : 'Next'), () => (last ? run() : next()), 'btn btn-primary'));
    box.replaceChildren(el('h2', { textContent: t('New site') }), stepper(), ...body(errors).filter(Boolean), nav);
  }
  function next() {
    sync();
    const r = validateWizard(WIZARD_STEPS[step].id, v);
    if (!r.ok) { render(r.errors); return; }
    step++;
    render();
    box.querySelector('input:not([type=file])')?.focus();
  }

  async function run() {
    sync();
    for (let i = 0; i < WIZARD_STEPS.length; i++) {
      const r = validateWizard(WIZARD_STEPS[i].id, v);
      if (!r.ok) { step = i; render(r.errors); return; }
    }
    try { store.setItem(ADMIN_TOKEN_KEY, v.token.trim()); } catch { /* storage off */ }
    const fd = new FormData();
    for (const f of v.files) fd.append('files[]', f, f.name);
    for (const [k, x] of wizardFields(v)) fd.append(k, x);
    const total = v.files.reduce((a, f) => a + f.size, 0);
    progress({ label: t('Uploading {size}…', { size: mb(total) }), log: '' });
    let res;
    try {
      const headers = { ...apiHeaders(), 'X-Hotspots-Admin': v.token.trim() }; // the uid: this device owns the upload
      const onProgress = (done, all) => progress({ label: `${t('Uploading: {p} % of {size}', { p: Math.round((100 * done) / all), size: mb(all) })}${done >= all ? t('. Checking the files…') : ''}`, log: '', pct: done / all });
      const r = o.fetch || typeof XMLHttpRequest === 'undefined'
        ? await doFetch('/api/sites', { method: 'POST', body: fd, headers })
        : await postWithProgress('/api/sites', fd, headers, onProgress);
      const j = await r.json().catch(() => ({}));
      if (r.status === 404) throw new Error(t('this server cannot create sites (no /api/sites). Update the server.'));
      if (r.status === 401 || r.status === 403) {
        try { store.removeItem(ADMIN_TOKEN_KEY); } catch { /* storage off */ }
        throw new Error(j.detail || t('the admin token was not accepted (or site creation is off on this server).'));
      }
      if (!r.ok) throw new Error(j.detail || `HTTP ${r.status}`);
      res = j;
      plan = planReport(j);
    } catch (e) {
      step = WIZARD_STEPS.length - 1;
      render({ token: t('Could not start: {msg}', { msg: e.message }) });
      return;
    }
    o.onCreated?.(res.id, res);
    poll(res.id);
  }
  function progress(view, id = null) {
    if (closed) return;
    const done = view.state === 'done', failed = view.failed;
    const acts = done
      ? [button(t('Close'), close, 'btn btn-quiet'), el('span', { className: 'spacer' }),
        el('a', { className: 'btn', href: siteArLink({ builtin: false, id, resultsUrl: `/results/sites/${encodeURIComponent(id)}/` }), target: '_blank', rel: 'noopener', textContent: t('Open in AR') }),
        o.onShare ? button(t('Share'), () => o.onShare(id)) : null,
        button(t('Plan a session'), () => { close(); o.onPlanSession?.(id); }, 'btn btn-primary')]
      : [button(failed ? t('Close') : id ? t('Close (keeps running)') : t('Cancel'), close, 'btn btn-quiet'), el('span', { className: 'spacer' }),
        failed ? button(t('Back to the form'), () => { step = 0; render(); }) : null,
        id && !failed ? button(t('Show the site'), () => { close(); o.onOpenSite?.(id); }) : null];
    box.replaceChildren(...[el('h2', { textContent: done ? t('Site ready') : failed ? t('Site failed') : t('Creating the site') }),
      el('p', { className: failed ? 'err' : done ? 'ok' : '', textContent: view.label }),
      plan ? el('div', { className: 'wz-plan small' },
        el('p', { className: 'muted', textContent: `${t('The server recognised')}${plan.kind ? ` (${plan.kind}${plan.crs ? `, ${plan.crs}` : ''})` : ''}:` }),
        el('ul', {}, ...plan.files.map((f) => el('li', {}, el('strong', { textContent: f.name }), `: ${f.text}`)))) : null,
      done || failed ? null : el('div', { className: `wz-bar${view.pct != null ? ' pct' : ''}` }, el('i', view.pct != null ? { style: `width:${(100 * view.pct).toFixed(1)}%` } : {})),
      view.log ? el('pre', { className: 'wz-log', textContent: view.log }) : null,
      el('div', { className: 'btn-row wz-nav' }, ...acts.filter(Boolean))].filter(Boolean));
  }
  async function poll(id) {
    if (closed) return;
    let view;
    try {
      const r = await doFetch(`/api/sites/${encodeURIComponent(id)}/job`, { cache: 'no-store' });
      if (r.ok) {
        const j = await r.json();
        plan = planReport(j) || plan;
        view = jobView(j);
      } else view = { state: 'unknown', label: t('Job status: HTTP {status}', { status: r.status }), log: '' };
    } catch (e) { view = { state: 'unknown', label: t('Job status not reachable ({msg}); retrying…', { msg: e.message }), log: '' }; }
    progress(view, id);
    if (view.finished) { o.onCreated?.(id); return; }
    pollTimer = setTimeout(() => poll(id), 2000);
  }

  if (o.jobId) poll(o.jobId); else { render(); preview(); }
  o.show(box);
  return { close };
}
