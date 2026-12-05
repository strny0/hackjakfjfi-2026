// Builds the ground overlay as a THREE.Group. Frame: x = east, y = up, z = -north, origin = site centre.
import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { siteMapper } from './geo.js';

const LINE_Y = 0.02;        // 2 cm above ground
const LINE_WIDTH_M = 0.12;  // world-unit line width
const LAYER_DY = 0.002;     // raster stacking (2 mm per layer) on top of polygonOffset

const toV3 = (enu, y) => new THREE.Vector3(enu.e, y, -enu.n);

function rasterLayer(layer, results, mapper, index) {
  const c = results.manifest.grid.corners_wgs84.map(([lon, lat]) => toV3(mapper.toEnu(lat, lon), LAYER_Y(index)));
  const [sw, se, ne, nw] = c;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([sw, se, ne, nw].flatMap((v) => [v.x, v.y, v.z]), 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  geo.setIndex([0, 1, 2, 0, 2, 3]); // CCW seen from above (+y)
  const tex = new THREE.TextureLoader().load(results.url(layer.file));
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshBasicMaterial({
    map: tex, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -1 - index, polygonOffsetUnits: -1 - index,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 1 + index;
  return mesh;
}
function LAYER_Y(i) { return i * LAYER_DY; }

function lineParts(geometry) {
  if (!geometry) return [];
  const t = geometry.type;
  if (t === 'LineString') return [geometry.coordinates];
  if (t === 'MultiLineString') return geometry.coordinates;
  if (t === 'Polygon') return geometry.coordinates;
  if (t === 'MultiPolygon') return geometry.coordinates.flat();
  return [];
}

async function linesLayer(layer, results, mapper, index) {
  const gj = await results.json(layer.file);
  const byColor = new Map();
  for (const f of gj.features || []) {
    const key = String(f.properties?.[layer.property]);
    const color = layer.colors?.[key] ?? layer.color ?? '#ffffff';
    if (!byColor.has(color)) byColor.set(color, []);
    const arr = byColor.get(color);
    for (const part of lineParts(f.geometry)) {
      for (let i = 0; i + 1 < part.length; i++) {
        for (const [lon, lat] of [part[i], part[i + 1]]) {
          const v = toV3(mapper.toEnu(lat, lon), LINE_Y + LAYER_Y(index));
          arr.push(v.x, v.y, v.z);
        }
      }
    }
  }
  const g = new THREE.Group();
  for (const [color, pos] of byColor) {
    if (!pos.length) continue;
    const geo = new LineSegmentsGeometry();
    geo.setPositions(pos);
    const mat = new LineMaterial({ color: new THREE.Color(color), linewidth: LINE_WIDTH_M * mapper.markScale, worldUnits: true, transparent: true, depthWrite: false });
    const l = new LineSegments2(geo, mat);
    l.renderOrder = 10 + index;
    g.add(l);
  }
  return g;
}

function labelSprite(text, size) {
  const cv = document.createElement('canvas');
  cv.width = 128; cv.height = 128;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = 'rgba(0,0,0,0.65)';
  ctx.beginPath(); ctx.arc(64, 64, 60, 0, 2 * Math.PI); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.font = 'bold 72px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(String(text), 64, 68);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  s.scale.set(size, size, 1);
  return s;
}

async function hotspotsLayer(results, mapper) {
  const g = new THREE.Group();
  if (!results.manifest.hotspots) return g;
  const gj = await results.json(results.manifest.hotspots);
  for (const f of gj.features || []) {
    const [lon, lat] = f.geometry.coordinates;
    const { e, n } = mapper.toEnu(lat, lon);
    const k = mapper.markScale;
    const r = k * Math.max(0.3, Math.min(f.properties.radius_m ?? 0.5, 3));
    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(r, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xff2020, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -8 }),
    );
    disc.position.set(e, 0.03, -n);
    disc.renderOrder = 20;
    const label = labelSprite(f.properties.id, 0.8 * k);
    label.position.set(e, 1.2 * k, -n);
    label.renderOrder = 21;
    const h = new THREE.Group();
    h.name = `hotspot-${f.properties.id}`;
    h.userData = { ...f.properties, e, n };
    h.add(disc, label);
    g.add(h);
  }
  return g;
}

/** Returns Promise<THREE.Group>. visible: Set of layer ids (default: manifest `visible` flags; "hotspots" = markers). */
export async function buildOverlay(results, siteId, { visible } = {}) {
  const m = results.manifest;
  const mapper = siteMapper(m, siteId);
  const root = new THREE.Group();
  root.name = 'overlay';
  root.userData.mapper = mapper;
  const vis = visible ?? new Set([...m.layers.filter((l) => l.visible).map((l) => l.id), 'hotspots']);
  let i = 0;
  for (const layer of m.layers) {
    let g;
    if (layer.kind === 'raster') g = rasterLayer(layer, results, mapper, i);
    else if (layer.kind === 'lines') g = await linesLayer(layer, results, mapper, i);
    else continue;
    const wrap = new THREE.Group();
    wrap.add(g);
    wrap.name = layer.id;
    wrap.visible = vis.has(layer.id);
    root.add(wrap);
    i++;
  }
  const hs = await hotspotsLayer(results, mapper);
  hs.name = 'hotspots';
  hs.visible = vis.has('hotspots');
  root.add(hs);
  return root;
}

export function setLayerVisible(group, id, bool) {
  const g = group.getObjectByName(id);
  if (g) g.visible = !!bool;
  return !!g;
}

/** LineMaterial needs the viewport size; call on resize / before render. */
export function setLineResolution(group, width, height) {
  group.traverse((o) => { if (o.material?.isLineMaterial) o.material.resolution.set(width, height); });
}
