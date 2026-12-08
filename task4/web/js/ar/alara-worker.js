// ALARA work off the main thread for overlay.js (alaraClient): {op: 'init', grid, corners, rings} once, then
// {op: 'route', start, goal, opts} -> alaraRoute and {op: 'buffer', rM} -> bufferSegments (a Float64Array, transferred);
// replies {id, r} or {id, error}.
import { alaraRoute, bufferSegments } from '../core/alara.js';

let grid = null, corners = null, rings = [];

self.onmessage = (e) => {
  const { id, op } = e.data;
  if (op === 'init') { ({ grid, corners, rings } = e.data); return; }
  try {
    if (op === 'route') self.postMessage({ id, r: alaraRoute(grid, corners, e.data.start, e.data.goal, e.data.opts) });
    else {
      const r = Float64Array.from(bufferSegments(rings, e.data.rM));
      self.postMessage({ id, r }, [r.buffer]);
    }
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
