import test from 'node:test';
import assert from 'node:assert/strict';
import { LOW_GPU, deviceTier, frameReasons, nextStored, readStored, storeLow } from '../core/device-tier.js';

test('device-tier: GPU strings', () => {
  const low = ['Mali-G52 MC2', 'ANGLE (ARM, Mali-G72 MP3, OpenGL ES 3.2)', 'Mali-G76', 'Mali-T880', 'Mali-450 MP',
    'Adreno (TM) 506', 'Adreno (TM) 610', 'ANGLE (Qualcomm, Adreno (TM) 618, OpenGL ES 3.2)', 'PowerVR Rogue GE8320'];
  const ok = ['Mali-G78 MP20', 'Mali-G710 MC10', 'Mali-G57 MC2', 'Adreno (TM) 640', 'Adreno (TM) 730', 'Adreno (TM) 6100',
    'ANGLE (Apple, Apple M1, OpenGL 4.1)', 'Apple GPU', 'Xclipse 920', ''];
  for (const r of low) assert.ok(LOW_GPU.test(r), r);
  for (const r of ok) assert.ok(!LOW_GPU.test(r), r);
});

test('device-tier: static rules, override and the stored downgrade', () => {
  const strong = { cores: 8, memGB: 8, renderer: 'Adreno (TM) 740' };
  assert.deepEqual(deviceTier(strong), { tier: 'normal', source: 'device', reasons: [] });
  assert.equal(deviceTier({ ...strong, cores: 4 }).tier, 'low');
  assert.deepEqual(deviceTier({ ...strong, memGB: 2 }).reasons, ['memory 2 GB']);
  assert.equal(deviceTier({ ...strong, renderer: 'Mali-G52' }).reasons[0], 'gpu Mali-G52');
  // missing inputs (iOS / Firefox hide deviceMemory, renderer masked) are not evidence
  assert.equal(deviceTier({ cores: undefined, memGB: undefined, renderer: '' }).tier, 'normal');
  assert.equal(deviceTier({ ...strong, stored: 'low' }).source, 'stored');
  assert.deepEqual(deviceTier({ cores: 2, override: 'normal' }), { tier: 'normal', source: 'url', reasons: ['?tier=normal'] });
  assert.equal(deviceTier({ ...strong, override: 'low' }).tier, 'low');
  assert.equal(deviceTier({ ...strong, override: 'bogus' }).tier, 'normal');
});

test('device-tier: frame rule', () => {
  const s = (p95, p50, n = 150) => ({ n, cpuMs: { p95 }, intMs: { p50 } });
  assert.deepEqual(frameReasons(s(12, 33.4)), [], 'a healthy 30 fps ARCore session');
  assert.deepEqual(frameReasons(s(31, 33)), ['cpu p95 31 ms']);
  assert.deepEqual(frameReasons(s(10, 50)), ['interval p50 50 ms']);
  assert.deepEqual(frameReasons(s(99, 99, 20)), [], 'too few frames to judge');
  assert.deepEqual(frameReasons(null), []);
});

test('device-tier: stored downgrade expires after a week', () => {
  const t = 1.7e12;
  assert.equal(readStored(storeLow(t), t + 3600e3), 'low');
  assert.equal(readStored(storeLow(t), t + 8 * 24 * 3600e3), null);
  assert.equal(readStored(null, t), null);
  assert.equal(readStored('normal', t), null);
});

test('device-tier: stored low only after two slow sessions in a row; a comfortable low session clears it', () => {
  const day = 24 * 3600e3, t = 1e12;
  // normal tier
  assert.equal(nextStored(null, { tier: 'normal', slow: true, cpuP95: 30 }, t), `slow:${t}`);
  assert.equal(readStored(`slow:${t}`, t), null, 'one slow session does not downgrade');
  assert.equal(nextStored(`slow:${t}`, { tier: 'normal', slow: true, cpuP95: 30 }, t + day), storeLow(t + day));
  assert.equal(nextStored(`slow:${t}`, { tier: 'normal', slow: false, cpuP95: 9 }, t + day), null, 'a fast session breaks the streak');
  assert.equal(nextStored(`slow:${t}`, { tier: 'normal', slow: true, cpuP95: 30 }, t + 8 * day), `slow:${t + 8 * day}`, 'an old mark does not count');
  // stored low tier
  assert.equal(nextStored(storeLow(t), { tier: 'low', slow: false, cpuP95: 9 }, t + day), null);
  assert.equal(nextStored(storeLow(t), { tier: 'low', slow: false, cpuP95: 15 }, t + day), storeLow(t));
  assert.equal(nextStored(storeLow(t), { tier: 'low', slow: true, cpuP95: 9 }, t + day), storeLow(t));
});
