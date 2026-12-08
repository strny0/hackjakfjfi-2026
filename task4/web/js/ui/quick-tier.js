import { STORE_KEY, deviceTier, readStored } from '../core/device-tier.js';

/** Device tier ('low' | 'normal') without the GPU probe, which needs a throwaway WebGL context: ?tier=, cores,
 *  memory and the downgrade stored after a slow session (core/device-tier.js). AR probes the GPU too. */
export function quickTier() {
  let stored = null;
  try { stored = readStored(globalThis.localStorage?.getItem(STORE_KEY)); } catch { /* storage blocked: no stored downgrade */ }
  const nav = globalThis.navigator || {};
  return deviceTier({ override: new URLSearchParams(globalThis.location?.search || '').get('tier'), stored,
    cores: nav.hardwareConcurrency, memGB: nav.deviceMemory }).tier;
}
