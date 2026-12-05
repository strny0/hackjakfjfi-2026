// Dig session on the phone (?session=ID, server: hotspots/sessions.py). DOM-free (node tests):
// the hotspot state machine, the heartbeat snapshot and an offline-tolerant event queue.
//
// Hotspot states: pending -> arrived (inside the pit radius) -> digging -> done; skipped from any open state;
// reopen puts done/skipped back to pending. done and skip move `current` to the next open hotspot.
import { llToEnu, enuToLl } from '../core/geo.js';
import { apiHeaders, editKeyFor, roleFromSearch } from './identity.js';

export const STATES = ['pending', 'arrived', 'digging', 'done', 'skipped'];
const OPEN = new Set(['pending', 'arrived', 'digging']);
const MAX_READINGS = 300;
const ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** Session id from a location.search string, or null. */
export function sessionIdFromSearch(search) {
  const id = new URLSearchParams(search || '').get('session');
  return id && ID_RE.test(id) ? id : null;
}

/** The session's hotspots in dig order (ids compared as strings); all hotspots when the list is empty. */
export function orderHotspots(hotspots, ids) {
  if (!ids?.length) return hotspots;
  const byId = new Map(hotspots.map((h) => [String(h.id), h]));
  const out = ids.map((id) => byId.get(String(id))).filter(Boolean);
  if (!out.length) console.warn('dig session lists no hotspot of this site; showing all');
  return out.length ? out : hotspots; // wrong site: show everything rather than nothing
}

/** Custom spot kinds the operator digs (a "note" spot is shown, not dug). */
export const DIG_KINDS = new Set(['pit', 'source']);
export const KIND_TEXT = { source: 'Suspected source', pit: 'Pit', note: 'Note' };

/** Ids the crew works through: the planned pipeline hotspots, then custom pit / source spots. */
export function digIds(session) {
  const ids = (session?.hotspots || []).map(String);
  for (const p of session?.spots || []) if (DIG_KINDS.has(p.kind) && !ids.includes(String(p.id))) ids.push(String(p.id));
  return ids;
}

/**
 * The session's custom spots as hotspot-like objects on the site: {id, lat, lon, e, n, label, kind, custom: true,
 * peak_uSv_h, radius_m, note}. Spots are stored in the survey-data frame; mapper: geo.js siteMapper (toSite,
 * origin), or null to keep data-frame coordinates (desk map). digOnly: only pit / source spots.
 */
export function spotHotspots(session, mapper = null, { digOnly = false } = {}) {
  return (session?.spots || []).filter((p) => !digOnly || DIG_KINDS.has(p.kind)).map((p) => {
    const ll = mapper ? mapper.toSite(p.lat, p.lon) : { lat: p.lat, lon: p.lon };
    const hs = {
      id: String(p.id), ...ll, label: p.label || KIND_TEXT[p.kind] || 'Spot', kind: p.kind, custom: true,
      peak_uSv_h: Number.isFinite(p.uSv_h) ? p.uSv_h : undefined, radius_m: Number.isFinite(p.radius_m) ? p.radius_m : 1, note: p.note || '',
    };
    if (mapper?.origin) Object.assign(hs, llToEnu(hs.lat, hs.lon, mapper.origin));
    return hs;
  });
}

/**
 * The crew's dig list: the session's pipeline hotspots in dig order, then its custom pit / source spots.
 * all: pipeline hotspots (site frame, with e/n). No session: all; a session with neither hotspots nor spots: all
 * (an empty plan shows everything, as before).
 */
export function sessionHotspots(all, session, mapper = null) {
  if (!session) return all;
  const custom = spotHotspots(session, mapper, { digOnly: true });
  const planned = session.hotspots?.length ? orderHotspots(all, session.hotspots) : custom.length ? [] : all;
  return [...planned, ...custom];
}

/** Fresh state for a session; `saved` (an earlier state of the same session) keeps progress over a reload. */
export function initState(session, saved = null) {
  const order = digIds(session);
  const hs = Object.fromEntries(order.map((id) => [id, STATES.includes(saved?.hs?.[id]) ? saved.hs[id] : 'pending']));
  const st = { sid: session.id, order, hs, current: null, readings: Array.isArray(saved?.readings) ? saved.readings.slice(-MAX_READINGS) : [] };
  st.current = order.includes(saved?.current) && OPEN.has(hs[saved.current]) ? saved.current : nextOpen(st, null);
  return st;
}

/** First open hotspot after `after` in dig order (wrapping), or null when all are done or skipped. */
export function nextOpen(state, after) {
  const { order, hs } = state;
  const i = order.indexOf(after);
  for (let k = 1; k <= order.length; k++) {
    const id = order[(i + k + order.length) % order.length];
    if (OPEN.has(hs[id])) return id;
  }
  return null;
}

/** {done, skipped, open, total}. */
export function progress(state) {
  const v = Object.values(state.hs);
  const done = v.filter((s) => s === 'done').length, skipped = v.filter((s) => s === 'skipped').length;
  return { done, skipped, open: v.length - done - skipped, total: v.length };
}

const ALLOWED = {
  arrive: ['pending'],
  dig: ['pending', 'arrived'],
  done: ['pending', 'arrived', 'digging'],
  skip: ['pending', 'arrived', 'digging'],
  reopen: ['done', 'skipped'],
};
const TO = { arrive: 'arrived', dig: 'digging', done: 'done', skip: 'skipped', reopen: 'pending' };

/**
 * action: {type: select|arrive|dig|done|skip|reopen, hotspot} or {type: 'reading', uSv_h, note, t, lat, lon,
 * dlat, dlon, hotspot}. Returns a new state, or the same object when the action does not apply (callers send
 * an event only on change).
 */
export function reduce(state, action) {
  const id = action.hotspot == null ? null : String(action.hotspot);
  if (action.type === 'reading') {
    const v = Number(action.uSv_h);
    if (!(v >= 0 && Number.isFinite(v))) return state;
    const r = { uSv_h: v, t: action.t ?? Date.now(), note: action.note || '' };
    for (const k of ['lat', 'lon', 'dlat', 'dlon']) if (Number.isFinite(action[k])) r[k] = action[k];
    if (id && id in state.hs) r.hotspot = id;
    return { ...state, readings: [...state.readings, r].slice(-MAX_READINGS) };
  }
  if (!id || !(id in state.hs)) return state;
  if (action.type === 'select') return state.current === id ? state : { ...state, current: id };
  if (!ALLOWED[action.type]?.includes(state.hs[id])) return state;
  const next = { ...state, hs: { ...state.hs, [id]: TO[action.type] } };
  if (action.type === 'done' || action.type === 'skip') { if (state.current === id || state.current == null) next.current = nextOpen(next, id); }
  else if (action.type === 'reopen' && next.current == null) next.current = id;
  return next;
}

/** Site lat/lon -> the survey-data frame (inverse of geo.js siteMapper), so ops draws every phone on one map. */
export function siteToData(manifest, siteId, lat, lon) {
  const site = manifest.sites?.[siteId];
  const [clon, clat] = manifest.grid.center_wgs84;
  if (!site) return { lat, lon };
  const { e, n } = llToEnu(lat, lon, { lat: site.center_lat, lon: site.center_lon });
  const th = (site.rotation_deg || 0) * Math.PI / 180, k = site.scale > 0 ? site.scale : 1;
  const c = Math.cos(th), s = Math.sin(th);
  return enuToLl((e * c - n * s) / k, (e * s + n * c) / k, { lat: clat, lon: clon });
}

/** Heading on the site (deg from north) -> heading in the data frame. */
export function headingToData(manifest, siteId, deg) {
  const rot = manifest.sites?.[siteId]?.rotation_deg || 0;
  return (((deg - rot) % 360) + 360) % 360;
}

const r6 = (v) => (Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null);
const r2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);

/**
 * Heartbeat body (without events). pose: ar module pose {lat, lon, e, n, headingDeg, accuracyM} or null;
 * calib: {acc_m, acc_deg, source, quality} or null.
 */
export function buildStatus({ device, state, pose, calib, manifest, siteId, t = Date.now() }) {
  const body = { device, site: siteId, current: state.current, hotspots: state.hs, readings: state.readings, calib: calib || {}, t };
  if (pose && Number.isFinite(pose.lat) && Number.isFinite(pose.lon)) {
    body.pos = { lat: r6(pose.lat), lon: r6(pose.lon), e: r2(pose.e), n: r2(pose.n), acc_m: r2(pose.accuracyM) };
    const d = siteToData(manifest, siteId, pose.lat, pose.lon);
    body.data_pos = { lat: r6(d.lat), lon: r6(d.lon) };
    if (Number.isFinite(pose.headingDeg)) {
      body.heading = r2(pose.headingDeg);
      body.data_heading = r2(headingToData(manifest, siteId, pose.headingDeg));
    }
  }
  return body;
}

/**
 * Events waiting for the server. send(body) -> Promise<boolean> (true = stored). Events stay queued (and in
 * storage, across reloads) until a post succeeds; the server drops duplicates by eid, so a resend after a
 * lost response is harmless. Only one post is in flight at a time.
 */
export class HeartbeatQueue {
  constructor({ send, storage = null, key = 'hotspots.sessionQueue', maxEvents = 100 }) {
    this.send = send; this.storage = storage; this.key = key; this.maxEvents = maxEvents;
    this.inFlight = null; this.lastOk = null; this.failures = 0; this.seq = 0;
    try { this.pending = JSON.parse(storage?.getItem(key) || '[]'); } catch { this.pending = []; }
    if (!Array.isArray(this.pending)) this.pending = [];
  }

  _persist() { try { this.storage?.setItem(this.key, JSON.stringify(this.pending)); } catch { /* storage full or off */ } }

  /** Queue an event ({type, hotspot?, ...}); gets an eid and a client time. */
  push(event) {
    const ev = { eid: `${Date.now().toString(36)}-${(this.seq++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`, t: Date.now(), ...event };
    this.pending.push(ev);
    if (this.pending.length > 1000) this.pending.splice(0, this.pending.length - 1000);
    this._persist();
    return ev;
  }

  /** Post the snapshot with up to maxEvents queued events. Resolves to true when the server took it. */
  flush(snapshot) {
    if (this.inFlight) return this.inFlight;
    const batch = this.pending.slice(0, this.maxEvents);
    this.inFlight = (async () => {
      let ok = false;
      try { ok = !!(await this.send({ ...snapshot, events: batch })); } catch { ok = false; }
      if (ok) {
        const sent = new Set(batch.map((e) => e.eid));
        this.pending = this.pending.filter((e) => !sent.has(e.eid));
        this._persist();
        this.lastOk = Date.now(); this.failures = 0;
      } else this.failures++;
      return ok;
    })().finally(() => { this.inFlight = null; });
    return this.inFlight;
  }
}

/** Device label: ?device=, else a stored one, else a short random "Phone xxxx" (stored). */
export function deviceLabel(search, storage) {
  const q = new URLSearchParams(search || '').get('device');
  try {
    if (q) { storage?.setItem('hotspots.deviceLabel', q); return q; }
    const s = storage?.getItem('hotspots.deviceLabel');
    if (s) return s;
    const v = `Phone ${Math.random().toString(36).slice(2, 6)}`;
    storage?.setItem('hotspots.deviceLabel', v);
    return v;
  } catch { return q || 'Phone'; }
}

const stateKey = (sid) => `hotspots.session.${sid}`;
export function loadState(storage, sid) { try { return JSON.parse(storage?.getItem(stateKey(sid)) || 'null'); } catch { return null; } }
export function saveState(storage, state) { try { storage?.setItem(stateKey(state.sid), JSON.stringify(state)); } catch { /* full */ } }

/** GET /api/sessions/{id}; throws with a readable message. */
// key: the session's edit key (this browser's by default); with it the server includes the devices' positions.
export async function fetchSession(id, { fetch: f = globalThis.fetch, base = '/', key = editKeyFor(id) } = {}) {
  const r = await f(`${base}api/sessions/${encodeURIComponent(id)}`, { cache: 'no-store', ...(key ? { headers: { 'X-Edit-Key': key } } : {}) });
  if (r.status === 404) throw new Error('session not found (expired or mistyped link)');
  if (!r.ok) throw new Error(`session: HTTP ${r.status}`);
  return r.json();
}

const OP_KEY_RE = /^[A-Za-z0-9_-]{20,64}$/;
const opKeyKey = (sid) => `hotspots.opKey.${sid}`;

/**
 * Headers that let this phone post status for session sid: the operator key from the QR link (?op=, remembered
 * per session so a reload without it still reports), the edit key when this browser manages the session, and
 * the anonymous uid (the owner device).
 */
export function statusHeaders(sid, search, storage = globalThis.localStorage) {
  let op = new URLSearchParams(search || '').get('op');
  if (op && OP_KEY_RE.test(op)) { try { storage?.setItem(opKeyKey(sid), op); } catch { /* storage off */ } }
  else { try { op = storage?.getItem(opKeyKey(sid)) || null; } catch { op = null; } }
  const h = apiHeaders(editKeyFor(sid, storage) || roleFromSearch(search || '', storage).editKey || null, { storage });
  if (op && OP_KEY_RE.test(op)) h['X-Operator-Key'] = op;
  return h;
}

/** A send() for HeartbeatQueue: POST /api/sessions/{id}/status, false on any failure (offline, 5xx, 403).
 *  headers: statusHeaders() (the operator key). */
export function statusSender(id, { fetch: f = globalThis.fetch, base = '/', timeoutMs = 8000, headers = {} } = {}) {
  return async (body) => {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl && setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await f(`${base}api/sessions/${encodeURIComponent(id)}/status`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctl?.signal,
      });
      return r.ok;
    } catch { return false; } finally { clearTimeout(timer); }
  };
}

/**
 * Live session updates: EventSource on /api/sessions/{id}/events, polling GET every pollMs when SSE is
 * unavailable or keeps failing. onSession(session) gets every new revision; with planOnly only plan edits
 * (plan_rev) are reported, not heartbeats, and the stream asks for ?split=1 so heartbeats arrive as small `status`
 * frames instead of the full session. since: the rev (plan_rev with planOnly) the caller already has.
 * Returns stop().
 */
export function watchSession(id, onSession, { planOnly = false, since = null, pollMs = 10000, fetch: f = globalThis.fetch, base = '/', EventSource: ES = globalThis.EventSource, key = editKeyFor(id) } = {}) {
  let last = since, es = null, timer = null, stopped = false, errors = 0;
  const seen = (s) => {
    const k = planOnly ? s.plan_rev ?? 1 : s.rev;
    if (k === last || stopped) return;
    last = k;
    onSession(s);
  };
  const poll = async () => {
    if (stopped) return;
    try { seen(await fetchSession(id, { fetch: f, base, key })); } catch { /* offline: try again */ }
    timer = setTimeout(poll, pollMs);
  };
  if (typeof ES === 'function') {
    const q = new URLSearchParams();   // EventSource sends no headers: the edit key goes in the query
    if (planOnly) q.set('split', '1');
    if (key) q.set('key', key);
    es = new ES(`${base}api/sessions/${encodeURIComponent(id)}/events${q.toString() ? `?${q}` : ''}`);
    es.addEventListener('session', (e) => { errors = 0; try { seen(JSON.parse(e.data)); } catch { /* bad frame */ } });
    es.onerror = () => { if (++errors >= 5 && !timer) { es.close(); es = null; poll(); } };
  } else poll();
  return () => { stopped = true; es?.close(); clearTimeout(timer); };
}
