// Billboard label sprites (frosted pill on a canvas) for the overlay and the marks.
import * as THREE from 'three';
import { labelHeight } from '../core/overlay-math.js';

const LABEL_FONT = '"SF Pro Display", "SF Pro Text", -apple-system, BlinkMacSystemFont, "Segoe UI Variable Display", "Segoe UI", "Helvetica Neue", sans-serif';

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Frosted-glass pill label on a canvas. lines: [{text, size, weight, color, track}]; dot: optional colour. */
export function labelTexture(lines, opts) {
  const cv = document.createElement('canvas');
  const aspect = drawLabel(cv, lines, opts);
  return { tex: canvasTexture(cv), aspect };
}

export function canvasTexture(cv) {
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Draw a label pill into canvas cv (resized to fit); returns its aspect ratio. */
export function drawLabel(cv, lines, { dot = null, padX = 34, padY = 22, gap = 6 } = {}) {
  const ctx = cv.getContext('2d');
  const font = (l) => `${l.weight ?? 600} ${l.size}px ${LABEL_FONT}`;
  const widths = lines.map((l) => {
    ctx.font = font(l);
    return ctx.measureText(l.text).width + (l.track ?? 0) * l.text.length;
  });
  const dotW = dot ? lines[0].size * 0.62 + 14 : 0;
  const w = Math.ceil(Math.max(...widths) + dotW + 2 * padX);
  const h = Math.ceil(lines.reduce((s, l) => s + l.size * 1.18, 0) + gap * (lines.length - 1) + 2 * padY);
  cv.width = w + 8; cv.height = h + 8;
  ctx.translate(4, 4);
  roundRect(ctx, 0, 0, w, h, Math.min(h / 2, 34));
  ctx.fillStyle = 'rgba(20,20,23,0.80)';
  ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,255,255,0.16)'; ctx.stroke();
  let y = padY;
  ctx.textBaseline = 'top';
  lines.forEach((l, i) => {
    ctx.font = font(l);
    ctx.fillStyle = l.color ?? '#fff';
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${l.track ?? 0}px`;
    const x = padX + (i === 0 ? dotW : 0);
    ctx.fillText(l.text, x, y + l.size * 0.06);
    if (i === 0 && dot) {
      const r = l.size * 0.31;
      ctx.beginPath(); ctx.arc(padX + r, y + l.size * 0.58, r, 0, 2 * Math.PI);
      ctx.fillStyle = dot; ctx.fill();
    }
    y += l.size * 1.18 + gap;
  });
  return cv.width / cv.height;
}

const _cam = new THREE.Vector3(), _pos = new THREE.Vector3();

/** Billboard sprite, anchored at its bottom centre, sized each frame to a ~constant on-screen height. */
export function labelSprite(lines, opts, sizeOpts) {
  const { tex, aspect } = labelTexture(lines, opts);
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false, sizeAttenuation: true });
  const s = new THREE.Sprite(mat);
  s.center.set(0.5, 0);
  s.userData.size = { ...sizeOpts };
  s.userData.aspect = aspect;
  s.frustumCulled = false;
  s.onBeforeRender = (renderer, scene, camera) => {
    _cam.setFromMatrixPosition(camera.matrixWorld);
    _pos.setFromMatrixPosition(s.matrixWorld);
    const h = labelHeight(_pos.distanceTo(_cam), s.userData.size);
    s.scale.set(h * s.userData.aspect, h, 1);
    s.updateMatrix();
    if (s.parent) s.matrixWorld.multiplyMatrices(s.parent.matrixWorld, s.matrix);
    else s.matrixWorld.copy(s.matrix);
  };
  return s;
}

/** Redraw a labelSprite in place (same canvas); a new texture only when the canvas size changed. */
export function redrawLabel(s, lines, opts) {
  const mat = s.material, cv = mat.map.image, w = cv.width, h = cv.height;
  s.userData.aspect = drawLabel(cv, lines, opts);
  if (cv.width === w && cv.height === h) mat.map.needsUpdate = true;
  else { mat.map.dispose(); mat.map = canvasTexture(cv); mat.needsUpdate = true; }
}
