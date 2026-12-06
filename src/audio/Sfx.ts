/**
 * Sound effects, all synthesised with WebAudio for now (placeholders, to be
 * swapped for recordings): the ball's rumble down the lane, pins crashing,
 * the gutter, the pinsetter and ball return, and strike / spare jingles.
 * The context starts on the first tap or key, which is when browsers allow sound.
 */
let ac: AudioContext | null = null;
let master: GainNode | null = null;
let noiseBuf: AudioBuffer | null = null;
const SFX_GAIN = 0.8;
let sfxOn = true;
/** the continuous rolling rumble */
let rumble: { g: GainNode; f: BiquadFilterNode } | null = null;
/** the reverb send */
let room: GainNode | null = null;

/** the sound-effects toggle: every effect goes through `master` */
export function setSfxOn(on: boolean) {
  sfxOn = on;
  if (master) master.gain.value = on ? SFX_GAIN : 0;
}

function ctx(): AudioContext | null {
  if (!ac) {
    const AC = window.AudioContext || (window as any).webkitAudioContext;
    if (!AC) return null;
    ac = new AC();
    master = ac.createGain();
    master.gain.value = sfxOn ? SFX_GAIN : 0;
    const comp = ac.createDynamicsCompressor();
    master.connect(comp).connect(ac.destination);
    // a bowling alley's room: a short, dark synthetic reverb tail
    const len = Math.floor(ac.sampleRate * 1.3);
    const ir = ac.createBuffer(2, len, ac.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        lp = lp * 0.55 + (Math.random() * 2 - 1) * 0.45;   // darker than white noise
        d[i] = lp * Math.pow(1 - i / len, 3.2);
      }
    }
    const conv = ac.createConvolver();
    conv.buffer = ir;
    room = ac.createGain();
    room.gain.value = 0.28;
    room.connect(conv).connect(master);
    noiseBuf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
    const d = noiseBuf.getChannelData(0);
    // brown-ish noise: rumbles better than white
    let last = 0;
    for (let i = 0; i < d.length; i++) {
      const w = Math.random() * 2 - 1;
      last = (last + 0.04 * w) / 1.04;
      d[i] = i % 2 ? w : last * 3.5;
    }
  }
  if (ac.state === 'suspended') void ac.resume();
  return ac;
}

export function unlockAudio() {
  const kick = () => { ctx(); };
  addEventListener('pointerdown', kick, { capture: true });
  addEventListener('keydown', kick, { capture: true });
}

function env(g: GainNode, t: number, peak: number, attack: number, decay: number) {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
}

function noise(t: number, dur: number, type: BiquadFilterType, freq: number, q: number, peak: number, attack = 0.005, freqTo = 0) {
  const a = ctx(); if (!a || !master || !noiseBuf) return;
  const src = a.createBufferSource();
  src.buffer = noiseBuf;
  src.playbackRate.value = 0.8 + Math.random() * 0.4;
  const f = a.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
  if (freqTo) f.frequency.exponentialRampToValueAtTime(freqTo, t + attack + dur);
  const g = a.createGain();
  env(g, t, peak, attack, dur);
  src.connect(f).connect(g).connect(master);
  src.start(t, Math.random() * 1.5, attack + dur + 0.05);
}

function tone(t: number, freq: number, dur: number, type: OscillatorType, peak: number, attack = 0.004, glideTo = 0) {
  const a = ctx(); if (!a || !master) return;
  const o = a.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t);
  if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, t + dur);
  const g = a.createGain();
  env(g, t, peak, attack, dur);
  o.connect(g).connect(master);
  o.start(t); o.stop(t + attack + dur + 0.05);
}

const now = () => (ctx()?.currentTime ?? 0);

/** volume for a sound on someone else's lane */
let far = 1;
export function setFar(v: number) { far = v; }

/** how many pin sounds may start in a short window (a strike is dozens of contacts) */
let voices = 0;
let voicesT = 0;
const lastHit = new Map<string, number>();

/**
 * One knock on a pin, modal synthesis: a sub-millisecond click (the hard
 * nylon / Surlyn coating) excites a bank of narrow resonances (the rock
 * maple body, part hollow), each decaying fast like wood does. Every pin
 * rings a little differently.
 */
function knock(t: number, v: number, base: number, ratios: number[], qs: number[], gains: number[], muffle = 0) {
  const a = ctx(); if (!a || !master || !noiseBuf) return;
  const out = a.createGain();
  out.gain.value = 1;
  let dest: AudioNode = out;
  if (muffle) {
    const lp = a.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1400 - muffle * 900; lp.Q.value = 0.5;
    out.connect(lp); dest = lp;
  }
  dest.connect(master);
  if (room) { const send = a.createGain(); send.gain.value = 0.9; dest.connect(send).connect(room); }
  // the excitation: a very short noise burst; harder hits are brighter (shorter)
  const src = a.createBufferSource();
  src.buffer = noiseBuf;
  const ex = a.createGain();
  const len = 0.0035 - v * 0.002;
  ex.gain.setValueAtTime(0, t);
  ex.gain.linearRampToValueAtTime(1, t + 0.0004);
  ex.gain.exponentialRampToValueAtTime(0.0001, t + len + 0.004);
  src.connect(ex);
  const detune = 0.92 + Math.random() * 0.16;
  ratios.forEach((r, i) => {
    const f = a.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = base * r * detune * (0.985 + Math.random() * 0.03);
    f.Q.value = qs[i];
    const g = a.createGain();
    // a narrow bandpass passes little energy: make it up, and brighter for hard hits
    g.gain.value = gains[i] * (qs[i] / 6) * (i === 0 ? 1 : 0.55 + v * 0.6);
    ex.connect(f).connect(g).connect(out);
  });
  // the coating's crack: the direct click, high-passed
  const hp = a.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2800; hp.Q.value = 0.7;
  const cg = a.createGain(); cg.gain.value = 0.35 + v * 0.5;
  ex.connect(hp).connect(cg).connect(out);
  out.gain.value = v * v * 0.9 + 0.04;
  src.start(t, Math.random() * 1.5, 0.08);
}

export type PinHit = 'ball' | 'pin' | 'deck' | 'pit';

export const Sfx = {
  /**
   * A pin being hit. `force` is the contact force (N), `key` identifies the
   * pair so one impact (several physics steps of contact) sounds once.
   */
  pin(force: number, kind: PinHit, key: string) {
    const a = ctx(); if (!a) return;
    const t0 = a.currentTime;
    const last = lastHit.get(key) ?? -1;
    if (t0 - last < 0.06) return;
    lastHit.set(key, t0);
    if (t0 - voicesT > 0.06) { voicesT = t0; voices = 0; }
    if (voices >= 9) return;
    voices++;
    const v = Math.min(1, Math.max(0, (Math.log10(force) - 1.5) / (kind === 'ball' ? 2.1 : 1.6))) * far;
    if (v < 0.03) return;
    const t = t0 + Math.random() * 0.006;
    if (kind === 'ball') {
      // the ball driving into the pocket: a heavy thock under the pin's crack
      tone(t, 120, 0.13, 'sine', 0.55 * v, 0.001, 62);
      noise(t, 0.05, 'lowpass', 700, 0.8, 0.4 * v, 0.001);
      knock(t, v, 760, [1, 2.31, 4.18, 6.05], [55, 48, 40, 30], [1, 0.75, 0.5, 0.3]);
    } else if (kind === 'pin') {
      // pin on pin: the bright, sharp clack that makes a strike
      knock(t, v, 880, [1, 2.31, 4.18, 6.05], [60, 50, 42, 32], [1, 0.8, 0.55, 0.35]);
    } else if (kind === 'deck') {
      // a pin falling onto the deck or a kickback: deeper, woodier, with the floor in it
      noise(t, 0.04, 'lowpass', 420, 0.7, 0.3 * v, 0.001);
      knock(t, v * 0.85, 560, [1, 2.4, 4.4], [45, 38, 30], [1, 0.6, 0.35]);
    } else {
      // into the pit: muffled by the cushion and the dark
      knock(t, v * 0.6, 520, [1, 2.4], [35, 30], [1, 0.5], 1);
    }
  },

  /**
   * The rolling rumble, set every frame: `level` 0-1 (speed, and how near the
   * lane is), `gutter` makes it hollower.
   */
  roll(level: number, gutter: boolean) {
    const a = ctx(); if (!a || !master || !noiseBuf) return;
    if (!rumble) {
      const src = a.createBufferSource();
      src.buffer = noiseBuf; src.loop = true;
      const f = a.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 180; f.Q.value = 2.5;
      const g = a.createGain(); g.gain.value = 0;
      src.connect(f).connect(g).connect(master);
      src.start();
      rumble = { g, f };
    }
    const t = a.currentTime;
    rumble.g.gain.setTargetAtTime(Math.min(0.9, level) * 0.75, t, 0.06);
    rumble.f.frequency.setTargetAtTime(gutter ? 420 : 120 + level * 120, t, 0.08);
    rumble.f.Q.setTargetAtTime(gutter ? 7 : 2.5, t, 0.1);
  },
  /** the ball landing on the lane */
  drop() {
    const t = now();
    tone(t, 90, 0.18, 'sine', 0.7 * far, 0.002, 50);
    noise(t, 0.08, 'lowpass', 900, 0.8, 0.35 * far);
  },
  /** the big one */
  strike() {
    const t = now() + 0.1;
    [523, 659, 784, 1047, 1319].forEach((f, i) => tone(t + i * 0.07, f, 0.22, 'square', 0.09));
    [1047, 1319, 1568].forEach((f) => tone(t + 0.42, f, 0.6, 'triangle', 0.12));
    noise(t + 0.42, 0.5, 'highpass', 6000, 0.6, 0.08);
  },
  spare() {
    const t = now() + 0.1;
    [659, 784, 988, 1319].forEach((f, i) => tone(t + i * 0.08, f, 0.2, 'triangle', 0.14));
  },
  /** a gutter ball: a sad little slide down */
  gutter() {
    const t = now() + 0.1;
    tone(t, 392, 0.22, 'triangle', 0.12, 0.004, 370);
    tone(t + 0.22, 330, 0.5, 'triangle', 0.12, 0.004, 247);
  },
  /** the pinsetter: a motor whirr and a clunk */
  sweep() {
    const t = now();
    noise(t, 1.6, 'bandpass', 260, 4, 0.06 * far, 0.2, 340);
    tone(t + 0.6, 70, 0.12, 'sine', 0.2 * far, 0.002);
    tone(t + 2.2, 80, 0.14, 'sine', 0.25 * far, 0.002);
  },
  /** the ball coming back up the return and knocking into its slot */
  ballBack() {
    const t = now();
    noise(t, 0.6, 'lowpass', 300, 1.2, 0.2 * far, 0.15);
    tone(t + 0.75, 110, 0.14, 'sine', 0.5 * far, 0.002, 80);
    tone(t + 0.75, 640, 0.05, 'triangle', 0.12 * far, 0.001);
  },
  pickup() {
    const t = now();
    tone(t, 160, 0.08, 'sine', 0.3, 0.002, 120);
  },
  beep(go = false) {
    const t = now();
    if (go) {
      tone(t, 1047, 0.12, 'triangle', 0.22);
      tone(t + 0.09, 1568, 0.3, 'triangle', 0.22);
      return;
    }
    tone(t, 880, 0.16, 'square', 0.14);
  },
  /** the end of the game */
  fanfare() {
    const t = now();
    [392, 523, 659, 784].forEach((f, i) => tone(t + i * 0.12, f, 0.3, 'triangle', 0.16));
    tone(t + 0.5, 1047, 0.8, 'triangle', 0.16);
  },
  ui() {
    tone(now(), 1100, 0.05, 'triangle', 0.12);
  },
};
