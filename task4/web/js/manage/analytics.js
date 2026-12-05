// Fire-and-forget usage events (POST /api/analytics, server: hotspots/analytics.py). Anonymous: the random uid
// from identity.js, the page, an event type and a few small props. Never throws, never blocks the UI.
import { getUid } from '../share/identity.js';

export const EVENT_TYPES = new Set(['page_view', 'mode_start', 'session_create', 'session_edit', 'spot_add',
  'measurement_add', 'share_open', 'calib_done']);
const SID_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** The event body, or null for an unknown type. props: up to 10 primitive values (strings cut to 80 chars). */
export function analyticsEvent(uid, type, page, { session = null, props = null } = {}) {
  if (!EVENT_TYPES.has(type)) return null;
  const ev = { uid, type, page: String(page || '').slice(0, 40) };
  if (session && SID_RE.test(session)) ev.session = session;
  if (props && typeof props === 'object') {
    const p = {};
    for (const [k, v] of Object.entries(props).slice(0, 10)) {
      if (v == null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) p[k] = v ?? null;
      else if (typeof v === 'string') p[k] = v.slice(0, 80);
    }
    if (Object.keys(p).length) ev.props = p;
  }
  return ev;
}

const PAGE = () => {
  const path = globalThis.location?.pathname || '';
  return (path.split('/').pop() || 'index.html').replace(/\.html$/, '') || 'index';
};

/** Send one event; sendBeacon when available (survives navigation), else fetch keepalive. */
export function track(type, opts = {}, { page = PAGE(), navigator: nav = globalThis.navigator, fetch: f = globalThis.fetch } = {}) {
  try {
    const ev = analyticsEvent(getUid(), type, page, opts);
    if (!ev) return false;
    const body = JSON.stringify(ev);
    if (nav?.sendBeacon && typeof Blob === 'function' && nav.sendBeacon('/api/analytics', new Blob([body], { type: 'application/json' }))) return true;
    f?.('/api/analytics', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
    return true;
  } catch { return false; }
}
