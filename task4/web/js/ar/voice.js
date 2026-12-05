// Optional spoken guidance (Web Speech API): "Hotspot 2, caesium 137, 12 metres, slightly right".
// Hands-free for someone in gloves. Off by default. guidancePhrase / createVoiceGate are pure (node-tested);
// createVoice is the speechSynthesis player.

import { lang, t, tn } from '../i18n/i18n.js';

export const VOICE_LABEL = 'Voice guidance';
export const VOICE_HINT = 'speaks distance and direction';
const VOICE_KEY = 'hotspots.voice.v1';

export const loadVoicePref = () => { try { return globalThis.localStorage?.getItem(VOICE_KEY) === '1'; } catch { return false; } };
export const saveVoicePref = (on) => { try { globalThis.localStorage?.setItem(VOICE_KEY, on ? '1' : '0'); } catch { /* storage off */ } };

const SPOKEN_NUCLIDE = { 'Cs-137': 'caesium 137', 'Co-60': 'cobalt 60', 'Co-57': 'cobalt 57', 'Ir-192': 'iridium 192' };
const spokenNuclide = (n) => (SPOKEN_NUCLIDE[n] ? t(SPOKEN_NUCLIDE[n]) : '');

const dirWord = (relDeg) => {
  const a = Math.abs(relDeg), right = relDeg > 0;
  if (a <= 15) return t('ahead');
  if (a <= 45) return t(right ? 'slightly right' : 'slightly left');
  if (a <= 135) return t(right ? 'turn right' : 'turn left');
  return t('behind you');
};

/** Turn instruction from relativeDeg (> 0 = turn right). prev: the word last spoken; it is kept until the angle
 *  is 5° past the boundary, so compass noise at 15° / 45° / 135° does not re-trigger the phrase. */
export function spokenDirection(relDeg, prev) {
  const w = dirWord(relDeg);
  return prev && prev !== w && (dirWord(relDeg - 5) === prev || dirWord(relDeg + 5) === prev) ? prev : w;
}

const metresStep = (d) => (d < 10 ? 1 : d < 50 ? 5 : 10);
const metresWord = (d) => {
  const m = Math.max(1, Math.round(d / metresStep(d)) * metresStep(d));
  return tn(m, '{n} metre', '{n} metres');
};

/** Distance rounded the way it is spoken: 1 m steps below 10 m, 5 m below 50 m, then 10 m. prev: kept until the
 *  distance is 30 % of a step past the bucket edge (GPS jitter). null for a missing distance. */
export function spokenMetres(d, prev) {
  if (!Number.isFinite(d)) return null;
  const w = metresWord(d), h = 0.3 * metresStep(d);
  return prev && prev !== w && (metresWord(Math.max(0, d - h)) === prev || metresWord(d + h) === prev) ? prev : w;
}

/**
 * {key, text, dir, dist} for a guidance state, or null. key changes only when the spoken content would: a
 * different target, cue, direction word or distance bucket. g: guidance() result with target; cue: digCue()
 * result or null; prev: {dir, dist} last spoken (hysteresis).
 */
export function guidancePhrase(g, cue, prev = {}) {
  if (!g?.target) return null;
  const id = g.target.id;
  if (cue?.kind === 'dig') return { key: `dig:${id}`, text: t('Dig here. Hotspot {id}.', { id }) };
  if (cue?.kind === 'controlled') return { key: `ctl:${id}`, text: t('Controlled area. Dig only with radiation protection supervision.') };
  if (cue?.kind === 'uncertain') {
    return cue.title !== t('Off-limits zone unknown') // else the position cue (guidance.js digCue)
      ? { key: `unc:${id}`, text: t('Position not certain enough to dig here. Add a landmark.') }
      : { key: `unk:${id}`, text: t('Off-limits zone unknown. Check with radiation protection before digging.') };
  }
  const dist = spokenMetres(g.distanceM, prev.dist);
  if (!dist) return null;
  const dir = Number.isFinite(g.relativeDeg) ? spokenDirection(g.relativeDeg, prev.dir) : null;
  // Hotspot #1 style: H*(10) high but the spectrum does not back the nuclide tag, so do not name one.
  const nuc = g.target.spectrum_consistent === false ? t('dose anomaly') : spokenNuclide(g.target.nuclide);
  return { key: `go:${id}:${dir}:${dist}`, text: `${t('Hotspot {id}', { id })}${nuc ? `, ${nuc}` : ''}, ${dist}${dir ? `, ${dir}` : ''}.`, dir, dist };
}

/** Rough speaking time of a phrase (ms) at rate ~1. */
export const speechMs = (text) => 400 + 65 * text.length;

/**
 * Rate limit: (phrase, tMs) => text to speak or null; call it every frame / fix. Speaks when the key changes.
 * A direction phrase ("go:") waits minGapMs after the last utterance and until that utterance has been spoken.
 * A dig / controlled / uncertain cue is urgent: it may cut a direction phrase, but waits urgentGapMs after the
 * last utterance and never cuts another urgent one (an alert noted with gate.note(tMs, text, true)).
 */
export function createVoiceGate(minGapMs = 4000, urgentGapMs = 1500) {
  let spokenKey = null, lastT = -Infinity, busyUntil = -Infinity, busyUrgent = false;
  const note = (tMs, text, urgent) => { lastT = tMs; busyUntil = tMs + speechMs(text); busyUrgent = !!urgent; };
  const gate = (phrase, tMs) => {
    if (!phrase || phrase.key === spokenKey) return null;
    const urgent = !phrase.key.startsWith('go:');
    const busy = tMs < busyUntil && (busyUrgent || !urgent);
    if (busy || tMs - lastT < (urgent ? urgentGapMs : minGapMs)) return null;
    spokenKey = phrase.key;
    note(tMs, phrase.text, urgent);
    return phrase.text;
  };
  gate.note = note;
  gate.reset = () => { spokenKey = null; lastT = -Infinity; busyUntil = -Infinity; busyUrgent = false; };
  return gate;
}

/** speechSynthesis player. iOS speaks only after a speak() inside a user gesture: start() from the toggle tap is
 *  one; a preference restored on load is unlocked on the next tap. */
export function createVoice() {
  const synth = globalThis.speechSynthesis;
  const now = () => globalThis.performance?.now() ?? Date.now();
  let active = false, prev = {}, timer = 0;
  const gate = createVoiceGate();
  const speak = (text) => {
    if (!synth || !text) return;
    const go = () => {
      try {
        const u = new SpeechSynthesisUtterance(text);
        u.lang = lang === 'cs' ? 'cs-CZ' : 'en-GB';
        u.rate = 1.05;
        synth.resume?.();
        synth.speak(u);
      } catch { /* no voices */ }
    };
    clearTimeout(timer);
    try {
      if (synth.speaking || synth.pending) {
        synth.cancel(); // never queue up stale directions
        timer = setTimeout(go, 60); // Chrome Android can drop a speak() right after cancel()
      } else go();
    } catch { /* ignore */ }
  };
  const unlock = () => {
    if (!active) return;
    try { synth.speak(new SpeechSynthesisUtterance('')); } catch { /* ignore */ }
    gate.reset(); // the current phrase is spoken again now that speech works
    prev = {};
  };
  const alert = (text) => { gate.note(now(), text, true); speak(text); };
  return {
    get active() { return active; },
    supported: !!synth,
    start() {
      active = true;
      gate.reset();
      prev = {};
      globalThis.document?.addEventListener('pointerdown', unlock, { once: true, capture: true });
      alert(t('Voice guidance on.'));
    },
    stop() {
      active = false;
      gate.reset();
      clearTimeout(timer);
      globalThis.document?.removeEventListener('pointerdown', unlock, { capture: true });
      try { synth?.cancel(); } catch { /* ignore */ }
    },
    /** Call on every guidance update (g null = no target); speaks only when the phrase changes (rate-limited). */
    update(g, cue, tMs) {
      if (!active) return;
      if (!g) { gate.reset(); prev = {}; return; }
      const phrase = guidancePhrase(g, cue, prev);
      const text = gate(phrase, tMs);
      if (!text) return;
      if (phrase.dist) prev = { dir: phrase.dir, dist: phrase.dist };
      speak(text);
    },
    /** One-off urgent message (off-limits entry): not cut by the next direction phrase. */
    say(text) { if (active) alert(text); },
  };
}
