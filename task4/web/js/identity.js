// Anonymous identity and the sessions this browser manages. DOM-free apart from the optional cookie (node tests).
//
// hotspots.uid: a random id (crypto.randomUUID) in localStorage, mirrored to the cookie hs_uid so it survives a
// localStorage clear and the server sees it on plain requests; sent as X-Hotspots-User. No personal data.
// hotspots.name: optional display name, sent with new sessions as created_by.
// hotspots.mySessions: {id: {editKey, title, updated}}; edit keys only ever live here (and in manager links).

const UID_KEY = 'hotspots.uid';
const NAME_KEY = 'hotspots.name';
const MINE_KEY = 'hotspots.mySessions';
const COOKIE = 'hs_uid';
export const UID_RE = /^[A-Za-z0-9-]{8,64}$/;
export const EDIT_KEY_RE = /^[A-Za-z0-9_-]{20,64}$/;
const SID_RE = /^[A-Za-z0-9_-]{16,64}$/;

const doc = () => (typeof document !== 'undefined' ? document : null);

function readCookie(d) {
  const m = /(?:^|;\s*)hs_uid=([^;]+)/.exec(d?.cookie || '');
  return m && UID_RE.test(m[1]) ? m[1] : null;
}

function newUid(crypto = globalThis.crypto) {
  if (crypto?.randomUUID) return crypto.randomUUID();
  const b = new Uint8Array(16);
  if (crypto?.getRandomValues) crypto.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** This browser's anonymous id: localStorage, else the cookie, else a new one; stored in both. */
export function getUid({ storage = globalThis.localStorage, document: d = doc(), crypto = globalThis.crypto } = {}) {
  let uid = null;
  try { uid = storage?.getItem(UID_KEY); } catch { /* storage off */ }
  if (!uid || !UID_RE.test(uid)) uid = readCookie(d) || newUid(crypto);
  try { storage?.setItem(UID_KEY, uid); } catch { /* storage off */ }
  if (d && readCookie(d) !== uid) {
    try { d.cookie = `${COOKIE}=${uid}; Max-Age=31536000; Path=/; SameSite=Lax`; } catch { /* no cookies */ }
  }
  return uid;
}

export function getName(storage = globalThis.localStorage) {
  try { return (storage?.getItem(NAME_KEY) || '').slice(0, 60); } catch { return ''; }
}

export function setName(name, storage = globalThis.localStorage) {
  const v = String(name || '').trim().slice(0, 60);
  try { if (v) storage?.setItem(NAME_KEY, v); else storage?.removeItem(NAME_KEY); } catch { /* storage off */ }
  return v;
}

/** Headers for API calls: the uid, plus X-Edit-Key when editKey is given. */
export function apiHeaders(editKey = null, opts = {}) {
  const h = { 'X-Hotspots-User': getUid(opts) };
  if (editKey) h['X-Edit-Key'] = editKey;
  return h;
}

/** {id: {editKey, title, updated}} kept in this browser. */
export function mySessions(storage = globalThis.localStorage) {
  try {
    const v = JSON.parse(storage?.getItem(MINE_KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

function saveMine(all, storage) {
  try { storage?.setItem(MINE_KEY, JSON.stringify(all)); } catch { /* full */ }
}

/** Remember (or update) a managed session; fields without a value keep the stored one. */
export function rememberSession(id, { editKey, title, updated } = {}, storage = globalThis.localStorage) {
  if (!SID_RE.test(id || '')) return false;
  const all = mySessions(storage);
  const cur = all[id] || {};
  all[id] = {
    editKey: EDIT_KEY_RE.test(editKey || '') ? editKey : cur.editKey || null,
    title: title ?? cur.title ?? '',
    updated: updated ?? cur.updated ?? null,
  };
  saveMine(all, storage);
  return true;
}

export function forgetSession(id, storage = globalThis.localStorage) {
  const all = mySessions(storage);
  delete all[id];
  saveMine(all, storage);
}

export function editKeyFor(id, storage = globalThis.localStorage) {
  const k = mySessions(storage)[id]?.editKey;
  return EDIT_KEY_RE.test(k || '') ? k : null;
}

/**
 * Role from a location.search: {sessionId, editKey, role: 'manager' | 'operator' | null}. A manager link
 * (?session=ID&edit=KEY) makes this browser a manager of the session (the key is remembered); role=operator
 * always wins (preview as operator); a plain ?session=ID is an operator link, unless this browser already
 * holds the session's key and asks for it with ?edit=1.
 */
export function roleFromSearch(search, storage = globalThis.localStorage) {
  const q = new URLSearchParams(search || '');
  const sid = q.get('session');
  const sessionId = sid && SID_RE.test(sid) ? sid : null;
  if (!sessionId) return { sessionId: null, editKey: null, role: null };
  if (q.get('role') === 'operator') return { sessionId, editKey: null, role: 'operator' };
  const edit = q.get('edit');
  if (edit && EDIT_KEY_RE.test(edit)) {
    rememberSession(sessionId, { editKey: edit }, storage);
    return { sessionId, editKey: edit, role: 'manager' };
  }
  if (edit === '1' && editKeyFor(sessionId, storage)) return { sessionId, editKey: editKeyFor(sessionId, storage), role: 'manager' };
  return { sessionId, editKey: null, role: 'operator' };
}
