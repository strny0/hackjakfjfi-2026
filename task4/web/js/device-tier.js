/**
 * Device tier for the AR view: 'low' trims the per-frame GPU/CPU work (XR framebuffer at 0.7 scale, no MSAA, no
 * contour pills), 'normal' leaves everything on.
 *
 *   deviceTier({ override, stored, cores, memGB, renderer }) -> { tier, source, reasons }   (before the session)
 *   frameReasons(perfSummary) -> reasons[]   (perf.js summary of a window after the warm-up; non-empty = slow)
 *   nextStored(raw, verdict) -> the stored value after a judged session (two slow sessions in a row -> 'low')
 *
 * Pure apart from probeRenderer(), which needs a DOM.
 */

/** GPUs that struggle with the camera feed + overlay: older Mali (T, 4xx, G51/52, G71/72/76), Adreno 1xx-5xx and
 *  the low-end 6xx (600-619), PowerVR. */
export const LOW_GPU = /Mali-(?:T\d|4\d\d|G5[12]\b|G7[126]\b)|Adreno\D{0,8}(?:[1-5]\d\d|6[01]\d)\b|PowerVR/i;

/** Frame rule: CPU p95 over 25 ms, or the median frame interval over 40 ms (ARCore runs the camera at 30 fps, so a
 *  healthy session already sits at ~33 ms; 40 means frames are being dropped). */
export const FRAME_RULE = { cpuP95Ms: 25, intP50Ms: 40, minFrames: 60 };

export const TIERS = ['low', 'normal'];
export const STORE_KEY = 'hs.deviceTier';
const STORE_TTL_MS = 7 * 24 * 3600e3;

/** localStorage value for a downgrade found from the frame times, applied to the next sessions for a week. */
export const storeLow = (now = Date.now()) => `low:${now}`;
export function readStored(raw, now = Date.now()) {
  const m = /^low:(\d+)$/.exec(raw ?? '');
  return m && now - Number(m[1]) < STORE_TTL_MS ? 'low' : null;
}

/** CPU p95 under which a session started in the stored 'low' tier counts as comfortable and clears the downgrade. */
export const RECOVER_CPU_P95_MS = 12;

/**
 * localStorage value after a judged session (null = remove the key). Normal tier: a slow session marks 'slow:t', the
 * second slow one in a row (within the TTL) stores 'low:t', a fast one clears the streak. Stored-low tier: a
 * comfortable session (cpu p95 < RECOVER_CPU_P95_MS, not slow) clears it, otherwise the value is kept (it still
 * expires after the TTL).
 */
export function nextStored(raw, { tier, slow, cpuP95 }, now = Date.now()) {
  if (tier === 'low') return !slow && cpuP95 < RECOVER_CPU_P95_MS ? null : raw ?? null;
  if (!slow) return null;
  const m = /^slow:(\d+)$/.exec(raw ?? '');
  return m && now - Number(m[1]) < STORE_TTL_MS ? storeLow(now) : `slow:${now}`;
}

export function deviceTier({ override = null, stored = null, cores = null, memGB = null, renderer = '' } = {}) {
  if (TIERS.includes(override)) return { tier: override, source: 'url', reasons: [`?tier=${override}`] };
  const reasons = [];
  if (Number.isFinite(cores) && cores > 0 && cores <= 4) reasons.push(`cores ${cores}`);
  if (Number.isFinite(memGB) && memGB > 0 && memGB <= 2) reasons.push(`memory ${memGB} GB`);
  if (renderer && LOW_GPU.test(renderer)) reasons.push(`gpu ${renderer}`);
  if (reasons.length) return { tier: 'low', source: 'device', reasons };
  if (stored === 'low') return { tier: 'low', source: 'stored', reasons: ['slow frames last session'] };
  return { tier: 'normal', source: 'device', reasons };
}

export function frameReasons(s, rule = FRAME_RULE) {
  if (!s || !(s.n >= rule.minFrames)) return [];
  const out = [];
  if (s.cpuMs?.p95 > rule.cpuP95Ms) out.push(`cpu p95 ${s.cpuMs.p95} ms`);
  if (s.intMs?.p50 > rule.intP50Ms) out.push(`interval p50 ${s.intMs.p50} ms`);
  return out;
}

/** UNMASKED_RENDERER_WEBGL of a throwaway context ('' when hidden or unavailable); the context is released. */
export function probeRenderer(doc = globalThis.document) {
  try {
    const g = doc.createElement('canvas').getContext('webgl2') || doc.createElement('canvas').getContext('webgl');
    if (!g) return '';
    const ext = g.getExtension('WEBGL_debug_renderer_info');
    const r = String(g.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : g.RENDERER) || '');
    g.getExtension('WEBGL_lose_context')?.loseContext();
    return r;
  } catch { return ''; }
}
