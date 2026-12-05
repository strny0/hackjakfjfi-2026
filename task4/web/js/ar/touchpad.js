// On-screen touch controls for the first-person walkers: a virtual stick (bottom left) to walk.
// Looking around stays a one-finger drag on the canvas. Shown on touch devices, or with ?touch=1.

/** True on a touch-first device, or when forced with ?touch=1 / hidden with ?touch=0. */
export function wantTouchControls(params = new URLSearchParams(location.search)) {
  const p = params.get('touch');
  if (p === '1') return true;
  if (p === '0') return false;
  return matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
}

/** Adds the stick to `parent`. Returns {stick: {x, y}} (x right, y forward, in [-1, 1]), read every frame. */
export function createTouchControls(parent) {
  const stick = { x: 0, y: 0 };
  const base = Object.assign(document.createElement('div'), { className: 'touch-stick' });
  const knob = Object.assign(document.createElement('div'), { className: 'touch-knob' });
  const hint = Object.assign(document.createElement('div'), { className: 'touch-hint', textContent: 'walk · rim = run' });
  base.append(knob, hint);
  parent.append(base);

  let id = null;
  const move = (e) => {
    const r = base.getBoundingClientRect();
    const rad = r.width / 2;
    let dx = (e.clientX - r.left - rad) / rad, dy = (e.clientY - r.top - rad) / rad;
    const m = Math.hypot(dx, dy);
    if (m > 1) { dx /= m; dy /= m; }
    stick.x = dx; stick.y = -dy;
    knob.style.transform = `translate(${dx * rad * 0.6}px, ${dy * rad * 0.6}px)`;
    base.classList.toggle('run', m >= 0.95);
  };
  const end = (e) => {
    if (e.pointerId !== id) return;
    id = null; stick.x = 0; stick.y = 0;
    knob.style.transform = '';
    base.classList.remove('active', 'run');
  };
  base.addEventListener('pointerdown', (e) => {
    if (id !== null) return;
    id = e.pointerId;
    base.setPointerCapture(id);
    base.classList.add('active');
    move(e);
    e.preventDefault();
  });
  base.addEventListener('pointermove', (e) => { if (e.pointerId === id) move(e); });
  base.addEventListener('pointerup', end);
  base.addEventListener('pointercancel', end);
  base.addEventListener('lostpointercapture', end);
  return { stick };
}
