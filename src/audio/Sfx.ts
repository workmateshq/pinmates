/**
 * Sound effects, all synthesised with WebAudio for now (placeholders, to be
 * swapped for recordings): the ball's rumble down the lane, pins crashing,
 * the gutter, the pinsetter and ball return, and strike / spare jingles.
 * The context starts on the first tap or key, which is when browsers allow sound.
 */
import crashUrl from '../sfx/bowling-pins-strike.mp3';
import pinUrl from '../sfx/single-pin.mp3';
import applauseUrl from '../sfx/applause.mp3';

let ac: AudioContext | null = null;
/** recordings, decoded once the context exists */
let crashBuf: AudioBuffer | null = null;
let pinBuf: AudioBuffer | null = null;
let applauseBuf: AudioBuffer | null = null;
let loaded = false;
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
  if (!loaded) {
    loaded = true;
    const a = ac;
    const load = (url: string, set: (b: AudioBuffer) => void) =>
      fetch(url).then((r) => r.arrayBuffer()).then((b) => a.decodeAudioData(b)).then(set).catch(() => {});
    load(crashUrl, (b) => { crashBuf = b; });
    load(pinUrl, (b) => { pinBuf = b; });
    load(applauseUrl, (b) => { applauseBuf = b; });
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

export const Sfx = {
  /** you won: the crowd applauds */
  applause() {
    const a = ctx(); if (!a || !master || !applauseBuf) return;
    const src = a.createBufferSource();
    src.buffer = applauseBuf;
    const g = a.createGain();
    g.gain.value = 0.9;
    src.connect(g).connect(master);
    src.start(a.currentTime + 0.05);
  },

  /**
   * A pin landing on the deck as it falls: the recorded knock, as loud as the
   * impact, with a touch of the room. `force` is the contact force (N).
   */
  pinFall(force: number, muffled = false) {
    const a = ctx(); if (!a || !master || !pinBuf) return;
    const now = a.currentTime;
    // log-scaled: ~60 N is a pin tipping softly over, ~3 kN is one thrown down hard
    const v = Math.min(1, Math.max(0.12, (Math.log10(force) - 1.7) / 1.8));
    const src = a.createBufferSource();
    src.buffer = pinBuf;
    src.playbackRate.value = 0.97 + Math.random() * 0.06; // no two pins quite alike
    const g = a.createGain();
    g.gain.value = v * v * 1.1 * far * (muffled ? 0.4 : 1);
    let tail: AudioNode = g;
    if (muffled) { const lp = a.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1200; g.connect(lp); tail = lp; }
    src.connect(g);
    tail.connect(master);
    if (room) { const send = a.createGain(); send.gain.value = 0.85; tail.connect(send).connect(room); }
    src.start(now + Math.random() * 0.004);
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
  /**
   * The recorded crash of the pins (strikes and spares). It starts at the
   * ball's impact, so `offset` skips what's already happened: it's called the
   * moment the last pin is clearly going down.
   */
  crash(offset = 0) {
    const a = ctx(); if (!a || !master || !crashBuf) return;
    if (offset >= crashBuf.duration - 0.3) return;
    const src = a.createBufferSource();
    src.buffer = crashBuf;
    const g = a.createGain();
    g.gain.value = far * 1.1;
    src.connect(g).connect(master);
    if (room) { const send = a.createGain(); send.gain.value = 0.35; g.connect(send).connect(room); }
    src.start(a.currentTime, offset);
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
