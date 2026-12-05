// Optional spoken guidance (Web Speech API): "Hotspot 2, caesium 137, 12 metres, slightly right".
// Hands-free for someone in gloves. Off by default. guidancePhrase / createVoiceGate are pure (node-tested);
// createVoice is the speechSynthesis player.

export const VOICE_LABEL = 'Voice guidance';
export const VOICE_HINT = 'speaks distance and direction';
const VOICE_KEY = 'hotspots.voice.v1';

export const loadVoicePref = () => { try { return globalThis.localStorage?.getItem(VOICE_KEY) === '1'; } catch { return false; } };
export const saveVoicePref = (on) => { try { globalThis.localStorage?.setItem(VOICE_KEY, on ? '1' : '0'); } catch { /* storage off */ } };

const SPOKEN_NUCLIDE = { 'Cs-137': 'caesium 137', 'Co-60': 'cobalt 60', 'Co-57': 'cobalt 57', 'Ir-192': 'iridium 192' };

/** Turn instruction from relativeDeg (> 0 = turn right). */
export function spokenDirection(relDeg) {
  const a = Math.abs(relDeg), side = relDeg > 0 ? 'right' : 'left';
  if (a <= 15) return 'ahead';
  if (a <= 45) return `slightly ${side}`;
  if (a <= 135) return `turn ${side}`;
  return 'behind you';
}

/** Distance rounded the way it is spoken: 1 m steps below 10 m, 5 m below 50 m, then 10 m. */
export function spokenMetres(d) {
  const step = d < 10 ? 1 : d < 50 ? 5 : 10;
  const m = Math.max(1, Math.round(d / step) * step);
  return `${m} ${m === 1 ? 'metre' : 'metres'}`;
}

/**
 * {key, text} for a guidance state. key changes only when the spoken content would: a different target, cue,
 * direction word or distance bucket. g: guidance() result with target; cue: digCue() result or null.
 */
export function guidancePhrase(g, cue) {
  if (!g?.target) return null;
  const id = g.target.id;
  if (cue?.kind === 'dig') return { key: `dig:${id}`, text: `Dig here. Hotspot ${id}.` };
  if (cue?.kind === 'controlled') return { key: `ctl:${id}`, text: 'Controlled area. Dig only with radiation protection supervision.' };
  if (cue?.kind === 'uncertain') {
    return /^Position/.test(cue.title)
      ? { key: `unc:${id}`, text: 'Position not certain enough to dig here. Add a landmark.' }
      : { key: `unk:${id}`, text: 'Off-limits zone unknown. Check with radiation protection before digging.' };
  }
  const dir = spokenDirection(g.relativeDeg ?? 0), dist = spokenMetres(g.distanceM);
  // Hotspot #1 style: H*(10) high but the spectrum does not back the nuclide tag, so do not name one.
  const nuc = g.target.spectrum_consistent === false ? 'dose anomaly' : SPOKEN_NUCLIDE[g.target.nuclide] ?? '';
  return { key: `go:${id}:${dir}:${dist}`, text: `Hotspot ${id}${nuc ? `, ${nuc}` : ''}, ${dist}, ${dir}.` };
}

/**
 * Rate limit: (phrase, tMs) => text to speak or null. Speaks when the key changes, no sooner than minGapMs after the
 * last utterance; the latest pending phrase is spoken once the gap has passed (call it every frame / fix).
 * A dig / controlled / uncertain cue is urgent and skips the gap.
 */
export function createVoiceGate(minGapMs = 4000) {
  let spokenKey = null, lastT = -Infinity;
  return (phrase, tMs) => {
    if (!phrase || phrase.key === spokenKey) return null;
    const urgent = !phrase.key.startsWith('go:');
    if (!urgent && tMs - lastT < minGapMs) return null;
    spokenKey = phrase.key;
    lastT = tMs;
    return phrase.text;
  };
}

/** speechSynthesis player. start() must run in a user gesture on iOS (it speaks a short confirmation). */
export function createVoice() {
  const synth = globalThis.speechSynthesis;
  let active = false;
  const gate = createVoiceGate();
  const say = (text) => {
    if (!synth || !text) return;
    try {
      synth.cancel(); // never queue up stale directions
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-GB';
      u.rate = 1.05;
      synth.speak(u);
    } catch { /* no voices */ }
  };
  return {
    get active() { return active; },
    supported: !!synth,
    start() { active = true; say('Voice guidance on.'); },
    stop() { active = false; try { synth?.cancel(); } catch { /* ignore */ } },
    /** Call on every guidance update; speaks only when the phrase changes (rate-limited). */
    update(g, cue, tMs) { if (active) say(gate(guidancePhrase(g, cue), tMs)); },
    /** One-off urgent message (off-limits entry). */
    say(text) { if (active) say(text); },
  };
}
