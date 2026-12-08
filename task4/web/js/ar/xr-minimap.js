// The AR minimap (ui/minimap.js) for ar-webxr.js: the site map, the room test's plain map at the phone's GPS, or none
// on the tabletop. A failure hides it and never stops AR.
import { t as tr } from '../i18n/i18n.js';
import { createMinimap } from '../ui/minimap.js';

/** kind: 'site' | 'room' | 'table'; tier: the resolved device tier for minimap.js. onReady(mm) gets the site minimap once
 *  built. Returns {logDiag(why), dispose()}. */
export function createXrMinimap({ miniEl, results, mapper, hotspots, rec, note, clear, googleKey, ionToken, tier, kind, onReady }) {
  let mini = null;
  // Tile counters, mode, ground height, every 15 s (caller) and on context loss / Google fallback (grey-map reports).
  const logDiag = (why = 'tick') => { try { rec.push({ k: 'event', name: 'minimap', why, ...mini.diag() }); } catch { /* diagnostics only */ } };
  // Disposed when AR ends: minimap.js's own render loop would keep ticking and could rebuild a context.
  const abort = typeof AbortController === 'function' ? new AbortController() : null;

  // Room test: a plain map (no data, no site points: they are at the NTK grid, not here) at the phone's real GPS
  // position. Geolocation feeds only this map, never the calibration or the pose; hidden until a fix arrives.
  function roomMinimap() {
    miniEl.hidden = true;
    const geo = globalThis.navigator?.geolocation;
    if (!globalThis.Cesium || !geo?.watchPosition) return;
    let rm = null, building = false, lastLl = null, fixes = 0;
    const say = (state, extra) => rec.push({ k: 'event', name: 'room-minimap', state, ...extra });
    const t15 = setTimeout(() => { if (!fixes) say('hidden', { why: 'no fix in 15 s' }); }, 15000);
    const onFix = ({ coords: c }) => {
      lastLl = { lat: c.latitude, lon: c.longitude, headingDeg: Number.isFinite(c.heading) ? c.heading : 0, groundM: 0 };
      if (!fixes++) say('fix', { accM: Math.round(c.accuracy) });
      miniEl.hidden = false;
      if (rm) { try { rm.update(lastLl); } catch (e) { console.error(e); } return; }
      if (building) return;
      building = true;
      createMinimap(miniEl, results, mapper, { googleKey, ionToken, plain: true, tier, signal: abort?.signal })
        .then((mm) => { rm = mm; rm.update(lastLl, true); })
        .catch((e) => { if (e?.name === 'AbortError') return; miniEl.hidden = true; say('failed', { error: String(e?.message || e) }); });
    };
    const onErr = (e) => { if (e?.code === 3) return; clearTimeout(t15); miniEl.hidden = true; say('hidden', { why: e?.code === 1 ? 'denied' : 'unavailable' }); };
    const id = geo.watchPosition(onFix, onErr, { enableHighAccuracy: true, maximumAge: 10000 });
    abort?.signal.addEventListener('abort', () => { clearTimeout(t15); geo.clearWatch(id); rm?.dispose?.(); }, { once: true });
  }

  if (kind === 'table') miniEl.hidden = true; // the map is on the table
  else if (kind === 'room') roomMinimap();
  else if (globalThis.Cesium) {
    createMinimap(miniEl, results, mapper, { googleKey, ionToken, hotspots, tier, signal: abort?.signal })
      .then((mm) => {
        mini = mm;
        // minimap.js rebuilds itself after a lost context: clear the note when it is back, or say it gave up.
        mm.onRebuilt = (r) => {
          logDiag(r?.ok ? 'rebuilt' : 'rebuild-failed');
          if (r?.ok) clear('minimap');
          else if (r?.gaveUp) note('minimap', tr('Minimap unavailable (graphics busy). Reopen AR to restore it'), false);
        };
        logDiag();
        if (mm.viewer.hsInfo) {
          mm.viewer.hsInfo.onContextLost = () => { logDiag('context-lost'); note('minimap', tr('Minimap lost its graphics context (GPU busy), restoring…'), false); };
          const prev = mm.viewer.hsInfo.onChange;
          mm.viewer.hsInfo.onChange = (i) => { prev?.(i); logDiag('fallback'); };
        }
        onReady(mm);
      })
      .catch((e) => { if (e?.name === 'AbortError') return; miniEl.hidden = true; note('minimap', `minimap: ${e.message || e}`); console.error(e); });
  } else miniEl.hidden = true;

  return {
    logDiag,
    dispose() { try { abort?.abort(); mini?.dispose?.(); } catch { /* best effort */ } },
  };
}
