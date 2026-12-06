// Session recorder: collects timestamped sensor / calibration events and ships them to the server.
//
// Log format: {v: 1, meta, events}
//   meta   {site, mode, ua, startedAt (epoch ms), truth?: {theta, te, tn}, label?}
//   events (t = ms since the recorder started, every event has t and k):
//     {t, k:'pose', p:[x,y,z], q:[x,y,z,w], yaw}            XR viewer pose, throttled to 2 Hz; yaw = deg
//     {t, k:'gps', lat, lon, acc, e, n}                      GPS fix, site ENU e/n (m), accuracy acc (m)
//     {t, k:'heading', deg, yaw, src}                        compass heading (deg) with the XR yaw at that instant, throttled to 5 Hz
//     {t, k:'hit', p:[x,y,z]}                                XR hit-test point on the ground
//     {t, k:'landmark', id, p:[x,y,z], e, n, lat, lon, sigma, label}   XR point matched to a site point
//     {t, k:'landmark-remove', id}
//     {t, k:'calib', T:{theta,te,tn}, sigmaThetaDeg, sigmaPosM, source, quality}   estimate snapshot
//     {t, k:'tracking', state, reset?}                       XR tracking state change; reset: true when the XR
//                                                            reference space was reset (all XR coordinates void)
//     {t, k:'event', name, ...}                              UI actions (e.g. name:'recalibrate')

const LS_TOKEN = 'hotspots.logToken';
const LS_PENDING = 'hotspots.pendingLog.'; // + recorder id; logs not yet uploaded (autosave)
const PENDING_MAX_CHARS = 3_000_000;       // all pending logs together (localStorage is ~5 M chars)
const MIN_DT_MS = { pose: 500, heading: 200 }; // 2 Hz / 5 Hz (pose was most of a log's bytes at 10 Hz)

/**
 * A JSON text as a request body: gzipped (CompressionStream, Content-Encoding: gzip, about a third of the bytes)
 * where the browser can, else the plain text. The server (app.py read_body) inflates it.
 * @returns {Promise<{body: string|ArrayBuffer, headers: object}>}
 */
export async function encodeBody(text, CS = globalThis.CompressionStream) {
  if (typeof CS === 'function') {
    try {
      const gz = new Blob([text]).stream().pipeThrough(new CS('gzip'));
      return { body: await new Response(gz).arrayBuffer(), headers: { 'Content-Encoding': 'gzip' } };
    } catch { /* no gzip here: plain */ }
  }
  return { body: text, headers: {} };
}

/**
 * Read ?logtoken= from a URL search string and persist it once, then drop it from the address bar
 * (history.replaceState) so it is not shared or bookmarked. Returns the stored token (or '').
 */
export function initLogToken(search = globalThis.location?.search ?? '', storage = globalThis.localStorage,
                             history = globalThis.history) {
  try {
    const params = new URLSearchParams(search);
    const tok = params.get('logtoken');
    if (tok && storage) {
      storage.setItem(LS_TOKEN, tok);
      if (history?.replaceState) {
        params.delete('logtoken');
        const qs = params.toString(), loc = globalThis.location;
        history.replaceState(history.state, '', `${loc?.pathname ?? ''}${qs ? `?${qs}` : ''}${loc?.hash ?? ''}`);
      }
    }
    return storage?.getItem(LS_TOKEN) || '';
  } catch { return ''; }
}

/** POST a log text to url with the stored X-Log-Token. */
async function postLog(text, { fetch: fetchImpl, storage, url }) {
  try {
    const { body, headers } = await encodeBody(text);
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Log-Token': storage?.getItem(LS_TOKEN) || '', ...headers },
      body,
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    let response = null;
    try { response = await res.json(); } catch { /* body optional */ }
    return { ok: true, response };
  } catch (e) { return { ok: false, error: String(e?.message ?? e) }; }
}

/** Autosaved logs not yet uploaded, oldest first: [{key, chars}]. */
export function listPendingLogs(storage = globalThis.localStorage) {
  const out = [];
  for (let i = 0; i < (storage?.length ?? 0); i++) {
    const key = storage.key(i);
    if (key?.startsWith(LS_PENDING)) out.push({ key, chars: storage.getItem(key)?.length ?? 0 });
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : 1));
}

/**
 * Upload every pending log (except `exclude`, e.g. the running recorder's key); uploaded ones are removed.
 * @returns {Promise<{key, ok, response?, error?}[]>}
 */
export async function uploadPendingLogs({ fetch = globalThis.fetch, storage = globalThis.localStorage,
                                          url = '/api/logs', exclude = null } = {}) {
  const results = [];
  for (const { key } of listPendingLogs(storage)) {
    if (key === exclude) continue;
    const r = await postLog(storage.getItem(key), { fetch, storage, url });
    if (r.ok) storage.removeItem(key);
    results.push({ key, ...r });
  }
  return results;
}

function browserDownload(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export class Recorder {
  /**
   * @param {{site, mode, ua?, startedAt?, truth?}} meta
   * @param {{clock?: () => number}} [opts]  clock in ms (default performance.now), injectable for tests
   */
  constructor(meta = {}, { clock = () => performance.now() } = {}) {
    this.clock = clock;
    this.t0 = clock();
    this.meta = { ...meta, ua: meta.ua ?? globalThis.navigator?.userAgent ?? '', startedAt: meta.startedAt ?? Date.now() };
    this.events = [];
    this.lastT = {}; // kind -> t of the last kept throttled event
    // localStorage key for autosave; zero-padded start time so keys sort oldest first.
    this.key = `${LS_PENDING}${String(this.meta.startedAt).padStart(15, '0')}-${Math.random().toString(36).slice(2, 8)}`;
  }

  /** Append an event (evt.t is set here). Returns false when dropped by the pose 2 Hz / heading 5 Hz throttle. */
  push(evt) {
    const t = this.clock() - this.t0;
    const minDt = MIN_DT_MS[evt.k];
    if (minDt) {
      if (t - (this.lastT[evt.k] ?? -Infinity) < minDt) return false;
      this.lastT[evt.k] = t;
    }
    this.events.push({ ...evt, t: Math.round(t) });
    return true;
  }

  toJSON() { return { v: 1, meta: this.meta, events: this.events }; }

  /**
   * Write the log to localStorage under this.key, evicting the oldest other pending logs to stay within
   * PENDING_MAX_CHARS. Returns false when it does not fit.
   */
  autosave(storage = globalThis.localStorage) {
    if (!storage) return false;
    const text = JSON.stringify(this.toJSON());
    if (text.length > PENDING_MAX_CHARS) return false;
    const others = listPendingLogs(storage).filter((p) => p.key !== this.key);
    let total = others.reduce((s, p) => s + p.chars, 0);
    for (;;) {
      if (total + text.length <= PENDING_MAX_CHARS) {
        try { storage.setItem(this.key, text); return true; } catch { /* quota: evict and retry */ }
      }
      const old = others.shift();
      if (!old) return false;
      storage.removeItem(old.key);
      total -= old.chars;
    }
  }

  /** Autosave whenever the page is hidden or unloaded (mobile browsers kill AR tabs without warning).
   *  Returns a function that removes the listeners. */
  enableAutosave({ win = globalThis.window, doc = globalThis.document, storage = globalThis.localStorage } = {}) {
    const onHide = () => this.autosave(storage);
    const onVis = () => { if (doc.visibilityState === 'hidden') onHide(); };
    win?.addEventListener('pagehide', onHide);
    doc?.addEventListener('visibilitychange', onVis);
    return () => { win?.removeEventListener('pagehide', onHide); doc?.removeEventListener('visibilitychange', onVis); };
  }

  /**
   * POST the log to /api/logs (X-Log-Token from localStorage); on any failure download it as a JSON file.
   * A successful upload removes this recorder's autosaved copy.
   * @returns {Promise<{via: 'server'|'download', response?: any, error?: string}>}
   */
  async save({ label = '', fetch = globalThis.fetch, storage = globalThis.localStorage,
               download = browserDownload, url = '/api/logs' } = {}) {
    if (label) this.meta.label = label;
    const text = JSON.stringify(this.toJSON());
    const r = await postLog(text, { fetch, storage, url });
    if (r.ok) {
      storage?.removeItem?.(this.key);
      return { via: 'server', response: r.response };
    }
    const { error } = r;
    const stamp = new Date(this.meta.startedAt).toISOString().replace(/[:.]/g, '-');
    const slug = (label || this.meta.label || 'session').replace(/[^\w-]+/g, '_');
    download(`${this.meta.site ?? 'site'}-${slug}-${stamp}.json`, text);
    return { via: 'download', error };
  }
}

/**
 * Live link: POST the recorder's events from index `from` (default: only events pushed from now on; 0 = the whole
 * run so far) every intervalMs to {url}/{name} (no token), so a developer
 * can follow a field test as it happens (server: logs/live/<name>.jsonl). Each batch starts with a
 * {k: 'sync', t, wall} event mapping recorder time to the wall clock; a backlog above maxBatch (no network
 * for a while, or a late start with from = 0) is cut to its newest events behind a {k: 'gap', dropped} marker;
 * maxBatch keeps one POST under the server's 512 KB chunk limit (pose events are ~250 bytes).
 * @returns {{stop(), flush(): Promise<void>, name, readonly sent}}
 */
export function startLiveLink(rec, { name, from = rec.events.length, intervalMs = 2000, maxBatch = 1500, fetch = globalThis.fetch,
                                     url = '/api/live', onState = () => {},
                                     now = () => Date.now() } = {}) {
  let idx = Math.min(Math.max(0, from), rec.events.length), busy = false, stopped = false, sent = 0, fails = 0, first = true;
  async function flush() {
    if (busy || stopped) return;
    const end = rec.events.length;
    let events = rec.events.slice(idx, end);
    if (!first && !events.length) return;
    if (events.length > maxBatch) events = [{ k: 'gap', t: events[0].t, dropped: events.length - maxBatch }, ...events.slice(-maxBatch)];
    const sync = { k: 'sync', t: Math.round(rec.clock() - rec.t0), wall: now() };
    const head = first ? [{ k: 'meta', t: 0, meta: rec.meta }, sync] : [sync];
    busy = true;
    try {
      const enc = await encodeBody(JSON.stringify({ events: [...head, ...events] }));
      const r = await fetch(`${url}/${name}`, {
        method: 'POST', body: enc.body,
        headers: { 'Content-Type': 'application/json', ...enc.headers },
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      idx = end; first = false; sent += events.length; fails = 0;
      onState({ ok: true, sent });
    } catch (e) {
      fails++;
      onState({ ok: false, error: String(e?.message || e), fails, sent });
    } finally { busy = false; }
  }
  const timer = setInterval(flush, intervalMs);
  return {
    name, flush,
    /** Last flush (after any POST in flight), then no more. */
    async stop() {
      clearInterval(timer);
      for (let i = 0; busy && i < 100; i++) await new Promise((r) => setTimeout(r, 50));
      await flush();
      stopped = true;
    },
    get sent() { return sent; },
  };
}
