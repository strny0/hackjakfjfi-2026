import test from 'node:test';
import assert from 'node:assert/strict';
import { canReadAsync, createReadback, downsample2x } from '../ar/xr-readback.js';

/** Minimal WebGL2 stand-in: one framebuffer of pixels, PBOs, fences the test signals by hand. */
function fakeGl(pixels) {
  const calls = [];
  const g = {
    PIXEL_PACK_BUFFER: 0x88eb, PIXEL_PACK_BUFFER_BINDING: 0x88ed, STREAM_READ: 0x88e1, RGBA: 0x1908, UNSIGNED_BYTE: 0x1401,
    SYNC_GPU_COMMANDS_COMPLETE: 0x9117, ALREADY_SIGNALED: 0x911a, TIMEOUT_EXPIRED: 0x911b, CONDITION_SATISFIED: 0x911c, WAIT_FAILED: 0x911d,
    bound: 'app-pbo', buffers: [], syncs: [], status: 0x911b, calls,
    getParameter(p) { assert.equal(p, g.PIXEL_PACK_BUFFER_BINDING); return g.bound; },
    createBuffer() { const b = { data: null, deleted: false }; g.buffers.push(b); return b; },
    deleteBuffer(b) { b.deleted = true; },
    bindBuffer(t, b) { assert.equal(t, g.PIXEL_PACK_BUFFER); g.bound = b; },
    bufferData(t, n) { calls.push('bufferData'); g.bound.data = new Uint8Array(n); },
    readPixels(x, y, w, h, f, ty, off) {
      calls.push('readPixels');
      assert.equal(typeof off, 'number', 'must read into the bound PBO, not client memory');
      g.bound.data.set(pixels.subarray(0, w * h * 4), off);
    },
    fenceSync() { const s = { deleted: false }; g.syncs.push(s); return s; },
    flush() { calls.push('flush'); },
    clientWaitSync(s, flags, timeout) { assert.equal(timeout, 0, 'never block'); return g.status; },
    deleteSync(s) { s.deleted = true; },
    getBufferSubData(t, off, dst, dstOff, len) { calls.push('getBufferSubData'); dst.set(g.bound.data.subarray(off, off + len), dstOff); },
  };
  return g;
}

test('xr-readback: pending until the fence signals, then the pixels; bindings restored', () => {
  const px = Uint8Array.from({ length: 4 * 2 * 4 }, (_, i) => i);
  const g = fakeGl(px);
  let clock = 0;
  const rb = createReadback({ now: () => clock });
  assert.ok(canReadAsync(g));
  assert.equal(rb.poll(g), null, 'nothing pending');
  assert.equal(rb.start(g, 4, 2, { tag: 'a' }), true);
  assert.equal(g.bound, 'app-pbo', 'PIXEL_PACK_BUFFER binding restored after start');
  assert.deepEqual(g.calls, ['bufferData', 'readPixels', 'flush']);
  assert.equal(rb.pending, true);
  assert.equal(rb.start(g, 4, 2, {}), false, 'one read in flight');
  clock = 16;
  assert.equal(rb.poll(g), null, 'GPU not there yet');
  assert.ok(!g.calls.includes('getBufferSubData'), 'no mapping before the fence');
  g.status = g.CONDITION_SATISFIED;
  clock = 40;
  const r = rb.poll(g);
  assert.equal(r.ok, true);
  assert.deepEqual([...r.buf], [...px]);
  assert.equal(r.w, 4); assert.equal(r.h, 2); assert.deepEqual(r.meta, { tag: 'a' }); assert.equal(r.waitMs, 40);
  assert.equal(g.bound, 'app-pbo', 'binding restored after poll');
  assert.equal(g.syncs[0].deleted, true);
  assert.equal(rb.pending, false);
  assert.equal(rb.poll(g), null);
  // Same size again: the buffer is reused, no new bufferData.
  g.calls.length = 0;
  g.status = g.ALREADY_SIGNALED;
  rb.start(g, 4, 2, { tag: 'b' });
  assert.deepEqual(g.calls, ['readPixels', 'flush']);
  assert.equal(rb.poll(g).meta.tag, 'b');
  assert.equal(g.buffers.length, 1);
  rb.dispose(g);
  assert.equal(g.buffers[0].deleted, true);
});

test('xr-readback: a fence that fails or never signals drops the read', () => {
  const g = fakeGl(new Uint8Array(64));
  let clock = 0;
  const rb = createReadback({ now: () => clock, maxWaitMs: 500 });
  rb.start(g, 2, 2, 1);
  clock = 400;
  assert.equal(rb.poll(g), null);
  clock = 501;
  const r = rb.poll(g);
  assert.deepEqual([r.ok, r.reason, r.meta], [false, 'timeout', 1]);
  assert.equal(g.syncs[0].deleted, true);
  assert.equal(rb.pending, false);
  rb.start(g, 2, 2, 2);
  g.status = g.WAIT_FAILED;
  assert.equal(rb.poll(g).reason, 'wait failed');
  // dispose with a read in flight deletes its fence too
  g.status = g.TIMEOUT_EXPIRED;
  rb.start(g, 2, 2, 3);
  rb.dispose(g);
  assert.equal(g.syncs[2].deleted, true);
  assert.equal(rb.pending, false);
});

test('xr-readback: errors propagate with the binding restored; WebGL1 is not async-capable', () => {
  const g = fakeGl(new Uint8Array(64));
  g.readPixels = () => { throw new Error('INVALID_OPERATION'); };
  const rb = createReadback();
  assert.throws(() => rb.start(g, 2, 2, null), /INVALID_OPERATION/);
  assert.equal(g.bound, 'app-pbo');
  assert.equal(rb.pending, false);
  assert.equal(canReadAsync({ readPixels() {} }), false);
  assert.equal(canReadAsync(null), false);
});

test('xr-readback: downsample2x box-filters and flips rows', () => {
  // 4x4 source, row 0 = bottom. Each 2x2 block has a distinct mean.
  const w2 = 4, h2 = 4, buf = new Uint8Array(w2 * h2 * 4);
  const val = (x, y) => (y < 2 ? (x < 2 ? 10 : 20) : (x < 2 ? 30 : 40)) + ((x + y) % 2 ? 1 : -1);
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) { const i = (y * w2 + x) * 4; buf[i] = buf[i + 1] = buf[i + 2] = val(x, y); buf[i + 3] = 7; }
  const { rgba, w, h } = downsample2x(buf, w2, h2);
  assert.equal(w, 2); assert.equal(h, 2);
  const r = (x, y) => rgba[(y * w + x) * 4];
  assert.deepEqual([r(0, 0), r(1, 0), r(0, 1), r(1, 1)], [30, 40, 10, 20], 'top row comes from the GL top (last rows)');
  assert.equal(rgba[3], 255);
});

test('xr-readback: a lost / restored context drops the read and recreates the buffer (no stale pixels)', () => {
  const g = fakeGl(Uint8Array.from({ length: 16 }, (_, i) => i));
  let lost = false;
  const live = new Set();
  const create = g.createBuffer;
  Object.assign(g, {
    isContextLost: () => lost,
    isBuffer: (b) => live.has(b),
    createBuffer() { const b = create(); live.add(b); return b; },
  });
  const rb = createReadback({ now: () => 0 });
  rb.start(g, 2, 2, 'a');
  lost = true;
  g.status = g.ALREADY_SIGNALED;
  assert.deepEqual((({ ok, reason, meta }) => ({ ok, reason, meta }))(rb.poll(g)), { ok: false, reason: 'context lost', meta: 'a' });
  assert.equal(rb.pending, false);
  // Restored: the old buffer is invalid (isBuffer false), so the next read uses a new one.
  lost = false;
  live.clear();
  g.calls.length = 0;
  rb.start(g, 2, 2, 'b');
  assert.equal(g.buffers.length, 2);
  assert.deepEqual(g.calls, ['bufferData', 'readPixels', 'flush']);
  const r = rb.poll(g);
  assert.equal(r.ok, true);
  assert.deepEqual([...r.buf], [...Array(16).keys()]);
});
