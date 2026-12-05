// Tabletop base map (ar-webxr.js, table mode): the imagery of the site under the data grid, laid in the grid's own
// frame just below the dose layers. ČÚZK orthophoto tiles (the simulator's open-data imagery), OpenStreetMap for a
// tile ČÚZK does not serve; a tile neither serves stays blank. Also the 3D buildings mesh (osm-buildings.js).
import * as THREE from 'three';
import { enuToLl, llToEnu } from '../core/geo.js';
import { CUZK_URL, OSM_URL } from '../sim/cesium-scene.js';

const MAX_TILES = 64;
const tileUrl = (tpl, z, x, y) => tpl.replace('{z}', z).replace('{x}', x).replace('{y}', y);
const lonOf = (x, z) => (x / 2 ** z) * 360 - 180;
const latOf = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
const tileX = (lon, z) => ((lon + 180) / 360) * 2 ** z;
const tileY = (lat, z) => { const r = (lat * Math.PI) / 180; return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z; };

function loadImage(urls) {
  return new Promise((resolve) => {
    const next = (i) => {
      if (i >= urls.length) { resolve(null); return; }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve({ img, i });
      img.onerror = () => next(i + 1);
      img.src = urls[i];
    };
    next(0);
  });
}

/**
 * Adds the base map to the overlay group (site frame, three x = e, z = -n) and resolves to the imagery used
 * ('cuzk', 'osm' or null). grid: room.js gridFrame() in site metres; origin: the site centre {lat, lon};
 * scale: site metres per real metre (siteMapper scale); px: canvas size of the longer grid side.
 */
export async function addTableMap(overlay, { grid, origin, scale, px = 2048, signal = null }) {
  const ppu = px / Math.max(grid.w, grid.h);
  const W = Math.max(2, Math.round(grid.w * ppu)), H = Math.max(2, Math.round(grid.h * ppu));
  const canvas = Object.assign(document.createElement('canvas'), { width: W, height: H });
  const ctx = canvas.getContext('2d');
  const ca = Math.cos(grid.angle), sa = Math.sin(grid.angle);
  // Site metres -> canvas pixels (x along the grid's SW-SE side, y down from its NW-NE side).
  const toPx = ([e, n]) => {
    const de = e - grid.c[0], dn = n - grid.c[1];
    return [(de * ca + dn * sa + grid.w / 2) * ppu, (grid.h / 2 - (-de * sa + dn * ca)) * ppu];
  };
  const toSite = (lat, lon) => { const p = llToEnu(lat, lon, origin); return [p.e * scale, p.n * scale]; }; // shrunk like the data
  // Corners of the grid in lon/lat, and a zoom where a tile pixel is about a canvas pixel.
  const corner = (gx, gy) => {
    const e = grid.c[0] + gx * ca - gy * sa, n = grid.c[1] + gx * sa + gy * ca;
    return enuToLl(e / scale, n / scale, origin);
  };
  const ll = [corner(-grid.w / 2, -grid.h / 2), corner(grid.w / 2, -grid.h / 2), corner(grid.w / 2, grid.h / 2), corner(-grid.w / 2, grid.h / 2)];
  const mpp = Math.max(grid.w, grid.h) / scale / px;
  let z = Math.max(12, Math.min(19, Math.round(Math.log2((156543.03 * Math.cos((origin.lat * Math.PI) / 180)) / mpp))));
  let x0, x1, y0, y1;
  for (;; z--) {
    x0 = Math.floor(Math.min(...ll.map((p) => tileX(p.lon, z)))); x1 = Math.floor(Math.max(...ll.map((p) => tileX(p.lon, z))));
    y0 = Math.floor(Math.min(...ll.map((p) => tileY(p.lat, z)))); y1 = Math.floor(Math.max(...ll.map((p) => tileY(p.lat, z))));
    if ((x1 - x0 + 1) * (y1 - y0 + 1) <= MAX_TILES || z <= 12) break;
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(grid.w, grid.h).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: texture, depthWrite: false }));
  mesh.name = 'table-basemap';
  mesh.rotation.y = grid.angle;
  mesh.position.set(grid.c[0], -0.004, -grid.c[1]);
  mesh.renderOrder = -1;
  overlay.add(mesh);

  const used = new Set();
  const jobs = [];
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      jobs.push(loadImage([tileUrl(CUZK_URL, z, x, y), tileUrl(OSM_URL, z, x, y)]).then((r) => {
        if (!r || signal?.aborted) return;
        used.add(r.i ? 'osm' : 'cuzk');
        const p0 = toPx(toSite(latOf(y, z), lonOf(x, z))), p1 = toPx(toSite(latOf(y, z), lonOf(x + 1, z)));
        const p2 = toPx(toSite(latOf(y + 1, z), lonOf(x, z)));
        const s = r.img.naturalWidth || 256;
        ctx.setTransform((p1[0] - p0[0]) / s, (p1[1] - p0[1]) / s, (p2[0] - p0[0]) / s, (p2[1] - p0[1]) / s, p0[0], p0[1]);
        ctx.drawImage(r.img, 0, 0);
        texture.needsUpdate = true;
      }));
    }
  }
  await Promise.all(jobs);
  return used.has('cuzk') ? 'cuzk' : used.has('osm') ? 'osm' : null;
}

/** Adds the 3D buildings (osm-buildings.js loadOsmBuildings result) to the overlay group: flat-shaded vertex
 *  colours, no lights. Returns the mesh (hide it with .visible). */
export function addTableBuildings(overlay, { positions, colors }) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  mesh.name = 'table-buildings';
  overlay.add(mesh);
  return mesh;
}
