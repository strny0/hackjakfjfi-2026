// Manager side of dig sessions: custom spots and measurements, the operator / manager links and the
// create / patch / delete / list API calls (server: hotspots/sessions.py). DOM-free (node tests).
import { apiHeaders, getName, rememberSession, forgetSession } from './identity.js';

export const SPOT_KINDS = ['source', 'pit', 'note'];
export const MAX_SPOTS = 300;
export const MAX_MEASUREMENTS = 2000;
const ID_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** A short id ("S7K2Q" / "M…") not used by any spot, measurement or hotspot of the session. */
export function newItemId(session, prefix = 'S', rnd = Math.random) {
  const used = new Set([...(session?.hotspots || []), ...(session?.spots || []).map((p) => p.id),
    ...(session?.measurements || []).map((m) => m.id)].map(String));
  for (let len = 4; ; len++) {
    for (let k = 0; k < 20; k++) {
      let id = prefix;
      for (let i = 0; i < len; i++) id += ID_CHARS[Math.floor(rnd() * ID_CHARS.length)];
      if (!used.has(id)) return id;
    }
  }
}

const r7 = (v) => Math.round(v * 1e7) / 1e7;
const num = (v) => (v === '' || v == null ? undefined : Number.isFinite(Number(v)) ? Number(v) : undefined);

/** A new spot at data-frame lat/lon. */
export function makeSpot(session, { lat, lon, kind = 'pit', label = '', uSv_h, radius_m, note = '', via = 'map', by = getName() } = {}) {
  const p = { id: newItemId(session, 'S'), lat: r7(lat), lon: r7(lon), kind: SPOT_KINDS.includes(kind) ? kind : 'pit',
    label: String(label).slice(0, 80), note: String(note).slice(0, 500), added_via: via, by, t: Date.now() / 1000 };
  const v = num(uSv_h), r = num(radius_m);
  if (v !== undefined && v >= 0) p.uSv_h = v;
  if (r !== undefined && r >= 0.1 && r <= 50) p.radius_m = r;
  return p;
}

/** A new dose measurement at data-frame lat/lon; null when uSv_h is not a non-negative number. */
export function makeMeasurement(session, { lat, lon, uSv_h, note = '', via = 'map', by = getName() } = {}) {
  const v = num(uSv_h);
  if (v === undefined || v < 0) return null;
  return { id: newItemId(session, 'M'), lat: r7(lat), lon: r7(lon), uSv_h: v, note: String(note).slice(0, 500), added_via: via, by, t: Date.now() / 1000 };
}

/** The session with a patch applied locally (same rules as the server), for optimistic UI. */
export function applyLocal(session, patch) {
  const s = { ...session };
  for (const k of ['title', 'site', 'description', 'hotspots', 'notes', 'landmarks', 'created_by']) if (k in patch) s[k] = patch[k];
  const drop = new Set((patch.delete || []).map(String));
  for (const key of ['spots', 'measurements']) {
    const items = new Map((s[key] || []).filter((it) => !drop.has(String(it.id))).map((it) => [it.id, it]));
    for (const it of patch[key] || []) items.set(it.id, { ...items.get(it.id), ...it });
    s[key] = [...items.values()];
  }
  return s;
}

const origin = (loc) => loc?.origin || '';
const webBase = (loc) => `${origin(loc)}${(loc?.pathname || '/web/').replace(/[^/]*$/, '')}`;

/** Operator link (view-only plan, dig progress); with the session's operator key (opKey) the phone may report
 *  progress (POST status), without it it only views. */
export function operatorLink(id, loc = globalThis.location, opKey = null) {
  return `${webBase(loc)}?session=${encodeURIComponent(id)}&role=operator${opKey ? `&op=${encodeURIComponent(opKey)}` : ''}`;
}

/** Manager link: carries the edit key; whoever opens it can change the plan. */
export function managerLink(id, editKey, loc = globalThis.location) {
  return `${webBase(loc)}manage.html?session=${encodeURIComponent(id)}&edit=${encodeURIComponent(editKey)}`;
}

/** The field app as manager (mode sim / ar) or as operator preview. */
export function fieldLink(id, { editKey = null, mode = null, operator = false, site = null } = {}, loc = globalThis.location) {
  const q = new URLSearchParams({ session: id });
  if (operator) q.set('role', 'operator');
  else if (editKey) q.set('edit', editKey);
  if (site) q.set('site', site);
  if (mode) q.set('mode', mode);
  return `${webBase(loc)}?${q}`;
}

/** {spots, pits, sources, measurements, hotspots} counts for lists. */
export function summarize(s) {
  const spots = s?.spots || [];
  return {
    hotspots: (s?.hotspots || []).length, spots: spots.length, measurements: (s?.measurements || []).length,
    pits: spots.filter((p) => p.kind === 'pit').length, sources: spots.filter((p) => p.kind === 'source').length,
  };
}

/** Body for a copy of session s (plan, spots and measurements; no progress, devices or owner). */
export function duplicateBody(s) {
  return {
    title: `${s.title || 'Session'} (copy)`.slice(0, 120), site: s.site || '', description: s.description || '',
    hotspots: s.hotspots || [], notes: s.notes || {}, landmarks: s.landmarks || [], spots: s.spots || [],
    measurements: s.measurements || [], created_by: getName(),
  };
}

async function call(f, url, init) {
  const r = await f(url, init);
  if (!r.ok) {
    let msg = `HTTP ${r.status}`;
    try { msg = (await r.json()).detail || msg; } catch { /* not JSON */ }
    const e = new Error(r.status === 403 ? 'not allowed: this browser has no edit key for the session' : msg);
    e.status = r.status;
    throw e;
  }
  return r.status === 204 ? null : r.json();
}

/** POST /api/sessions -> {id, url, edit_key}; the key is remembered in this browser. */
export async function createSession(body, { fetch: f = globalThis.fetch, storage = globalThis.localStorage } = {}) {
  const res = await call(f, '/api/sessions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...apiHeaders() }, body: JSON.stringify(body),
  });
  rememberSession(res.id, { editKey: res.edit_key, title: body.title || 'Session', updated: Date.now() / 1000 }, storage);
  return res;
}

/** PATCH /api/sessions/{id} -> the session after the edit. */
export async function patchSession(id, editKey, patch, { fetch: f = globalThis.fetch, storage = globalThis.localStorage, slim = false } = {}) {
  // slim: the reply is a summary ({id, title, updated, plan_rev, rev, n_*}) instead of the whole session
  const s = await call(f, `/api/sessions/${encodeURIComponent(id)}${slim ? '?slim=1' : ''}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', ...apiHeaders(editKey) }, body: JSON.stringify(patch),
  });
  rememberSession(id, { title: s.title, updated: s.updated }, storage);
  return s;
}

export async function deleteSession(id, editKey, { fetch: f = globalThis.fetch, storage = globalThis.localStorage } = {}) {
  await call(f, `/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE', headers: apiHeaders(editKey) });
  forgetSession(id, storage);
}

/** GET /api/sessions/{id}/operator -> the operator key (for the crew's link), or null without the edit key. */
export async function fetchOperatorKey(id, editKey, { fetch: f = globalThis.fetch } = {}) {
  try { return (await call(f, `/api/sessions/${encodeURIComponent(id)}/operator`, { headers: apiHeaders(editKey), cache: 'no-store' })).operator_key || null; } catch { return null; }
}

/** GET /api/my/sessions: summaries of the sessions this uid created (no keys). */
export function fetchMine({ fetch: f = globalThis.fetch } = {}) {
  return call(f, '/api/my/sessions', { headers: apiHeaders(), cache: 'no-store' });
}
