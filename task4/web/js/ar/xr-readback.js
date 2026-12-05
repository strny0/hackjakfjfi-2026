/**
 * Asynchronous WebGL2 pixel readback: readPixels into a PIXEL_PACK_BUFFER plus a fence, collected on a later frame
 * once the GPU has passed the fence. A synchronous readPixels into client memory waits for the GPU to finish all
 * queued work (the XR camera blit and the scene render), which on a weak phone costs a frame or more.
 *
 * Pure of DOM and three.js; `g` is any WebGL2-like context (a fake one in the tests).
 */

/** True when the context has everything the async path needs (WebGL2 PBO + sync objects). */
export function canReadAsync(g) {
  return !!g && typeof g.fenceSync === 'function' && typeof g.clientWaitSync === 'function' && typeof g.getBufferSubData === 'function'
    && typeof g.createBuffer === 'function' && g.PIXEL_PACK_BUFFER !== undefined && g.SYNC_GPU_COMMANDS_COMPLETE !== undefined;
}

/**
 * One read in flight at a time.
 *   start(g, w, h, meta): the source is the framebuffer bound as READ_FRAMEBUFFER; queues the read, returns true.
 *   poll(g): null while nothing is pending or the GPU is not there yet;
 *            { ok: true, buf, w, h, meta, waitMs } when the pixels are in (buf is reused: consume it before the next start);
 *            { ok: false, reason, meta, waitMs } when the read was dropped (fence wait failed or took > maxWaitMs,
 *            or the context was lost; the next start recreates the buffer).
 *   dispose(g): deletes the buffer and a pending fence.
 * The PIXEL_PACK_BUFFER binding is restored after every call; start/poll may throw (the caller decides the fallback).
 */
export function createReadback({ now = () => performance.now(), maxWaitMs = 1000 } = {}) {
  let pbo = null, ctx = null, size = 0, buf = null, pending = null;
  const withPack = (g, fn) => {
    const prev = g.getParameter(g.PIXEL_PACK_BUFFER_BINDING);
    try { return fn(); } finally { g.bindBuffer(g.PIXEL_PACK_BUFFER, prev); }
  };
  const drop = (g) => { if (pending) { try { g.deleteSync(pending.sync); } catch { /* lost context */ } pending = null; } };
  // A lost (or lost and restored) context invalidates the buffer and the fence: recreate them, never read a stale buf.
  const dead = (g) => !!g.isContextLost?.() || (pbo !== null && g.isBuffer?.(pbo) === false);
  return {
    get pending() { return !!pending; },
    start(g, w, h, meta) {
      if (pending) return false;
      const bytes = w * h * 4;
      withPack(g, () => {
        if (!pbo || ctx !== g || dead(g)) { pbo = g.createBuffer(); ctx = g; size = 0; }
        g.bindBuffer(g.PIXEL_PACK_BUFFER, pbo);
        if (size !== bytes) { g.bufferData(g.PIXEL_PACK_BUFFER, bytes, g.STREAM_READ); size = bytes; }
        g.readPixels(0, 0, w, h, g.RGBA, g.UNSIGNED_BYTE, 0);
      });
      const sync = g.fenceSync(g.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!sync) throw new Error('fenceSync returned null');
      g.flush(); // the fence must reach the GPU, or a zero-timeout poll never sees it signalled
      pending = { sync, w, h, meta, t0: now() };
      return true;
    },
    poll(g) {
      if (!pending) return null;
      const p = pending, waitMs = now() - p.t0;
      if (dead(g)) { pending = null; pbo = null; size = 0; return { ok: false, reason: 'context lost', meta: p.meta, waitMs }; }
      const st = g.clientWaitSync(p.sync, 0, 0);
      if (st === g.WAIT_FAILED) { drop(g); return { ok: false, reason: 'wait failed', meta: p.meta, waitMs }; }
      if (st === g.TIMEOUT_EXPIRED) {
        if (waitMs <= maxWaitMs) return null;
        drop(g);
        return { ok: false, reason: 'timeout', meta: p.meta, waitMs };
      }
      // ALREADY_SIGNALED / CONDITION_SATISFIED: the copy into the buffer is done, mapping it does not stall.
      drop(g);
      const bytes = p.w * p.h * 4;
      if (!buf || buf.length !== bytes) buf = new Uint8Array(bytes);
      withPack(g, () => {
        g.bindBuffer(g.PIXEL_PACK_BUFFER, pbo);
        g.getBufferSubData(g.PIXEL_PACK_BUFFER, 0, buf, 0, bytes);
      });
      return { ok: true, buf, w: p.w, h: p.h, meta: p.meta, waitMs };
    },
    dispose(g = ctx) {
      if (!g) return;
      drop(g);
      try { if (pbo) g.deleteBuffer(pbo); } catch { /* lost context */ }
      pbo = null; ctx = null; size = 0; buf = null;
    },
  };
}

/**
 * 2x2 box filter of a w2 x h2 RGBA readback, rows flipped (GL origin bottom left -> row 0 at the top), alpha 255.
 * Odd trailing rows/columns are ignored.
 */
export function downsample2x(buf, w2, h2) {
  const w = w2 >> 1, h = h2 >> 1, rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = 2 * h - 2 - 2 * y;
    for (let x = 0; x < w; x++) {
      const a = (sy * w2 + 2 * x) * 4, b = a + w2 * 4, d = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) rgba[d + c] = (buf[a + c] + buf[a + 4 + c] + buf[b + c] + buf[b + 4 + c] + 2) >> 2;
      rgba[d + 3] = 255;
    }
  }
  return { rgba, w, h };
}
