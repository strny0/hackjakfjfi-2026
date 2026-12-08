// Where the Gaussian-splat scenes live (too big for git): ?splats=<base URL>, else ../splats/<id>/ served by the
// task4 server, else the public Hugging Face dataset (SPLATS_PUBLIC). index.json at the base lists the scenes.

export const SPLATS_PUBLIC = 'https://huggingface.co/datasets/basta/hotspots-splats/resolve/main/';

const params = new URLSearchParams(location.search);
const cache = new Map();

/** Base URL (ending in '/') of scene `id`: its scene.json is base + 'scene.json'. */
export async function sceneBase(id) {
  if (cache.has(id)) return cache.get(id);
  const p = (async () => {
    const forced = params.get('splats');
    if (forced) return new URL(`${encodeURIComponent(id)}/`, new URL(forced.endsWith('/') ? forced : `${forced}/`, location.href)).href;
    const local = new URL(`../splats/${encodeURIComponent(id)}/`, location.href).href;
    try {
      const r = await fetch(`${local}scene.json`, { method: 'HEAD' });
      if (r.ok && (r.headers.get('content-type') || '').includes('json')) return local;
    } catch { /* offline / not served */ }
    return `${SPLATS_PUBLIC}${encodeURIComponent(id)}/`;
  })();
  cache.set(id, p);
  return p;
}

/** Scene list [{id, name, origin, georef}] from the public index (empty if unreachable). */
export async function listScenes() {
  const base = params.get('splats') || SPLATS_PUBLIC;
  try { return await (await fetch(new URL('index.json', base.endsWith('/') ? base : `${base}/`))).json(); } catch { return []; }
}
