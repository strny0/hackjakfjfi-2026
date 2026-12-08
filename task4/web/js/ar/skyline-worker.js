// Skyline work off the main thread (skyline.js workerCall): {op: 'seg'} sky segmentation, {op: 'match'} matchProfiles;
// replies {id, r} or {id, error}.
import { matchProfiles, segmentSky } from '../core/skyline-core.js';

self.onmessage = (e) => {
  const { id, op = 'match' } = e.data;
  try {
    if (op === 'seg') {
      const { rgba, w, h } = e.data;
      const s = segmentSky(rgba, w, h);
      self.postMessage({ id, r: { ok: s.ok, reason: s.reason, rows: s.rows } }, [s.rows.buffer]);
    } else {
      const { obs, model, opts } = e.data;
      self.postMessage({ id, r: matchProfiles(obs, model, opts) });
    }
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
