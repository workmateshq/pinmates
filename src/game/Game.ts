/**
 * The game: who bowls on which lane, picking up and throwing your ball, the
 * score sheets, the CPU bowlers in a solo game, and other players' balls
 * replayed on their lanes online.
 *
 * Everyone bowls their own ten frames on their own lane at their own pace;
 * the game ends when every sheet is complete, and the best total wins.
 */
import * as THREE from 'three';
import {
  BALL_R, COUNTDOWN, FULL_RACK, HAND_X, HAND_Z, HEAD_PIN_Z, LANE_W, LANES, PIN_SPOTS, laneX,
} from './consts';
import type { Lane } from './Lane';
import { Sheet, type Rack } from './Sheet';
import type { World } from './World';
import { Sfx, setFar } from '../audio/Sfx';
import { Music } from '../audio/Music';
import { online, avatarUrl, type RollMsg, type ShotMsg } from '../net/Online';
import { PIN_NAMES, type RoomPlayer } from '../net/Room';

export type Phase = 'menu' | 'countdown' | 'playing' | 'over';

export interface Seat {
  id: string;
  name: string;
  kind: 'me' | 'bot' | 'remote' | 'empty';
  lane: Lane;
  sheet: Sheet;
  /** CPU: how steady its aim is (radians), and when it next bowls */
  skill?: number;
  wait?: number;
  /** remote: their word on the last ball, and a shot that came in early */
  pending?: RollMsg | null;
  queued?: ShotMsg | null;
  avatar?: string;
  /** strikes in a row */
  streak?: number;
}

export interface Standing { name: string; score: number; me: boolean; bot: boolean }

/** flick speed (screen heights per second) and drag length (screen heights) of an ideal ball */
const IDEAL_SWIPE = 1.6;
const IDEAL_DRAG = 0.3;
/** stuck-to-the-mouse ball: upward speed (screen heights / s) that counts as a flick */
const STICKY_FLICK = 0.8;
const STICKY_PEAK_SCALE = 0.75;
const BEST_KEY = 'pinmates.best';
/** the release point: just past the foul line */
const RELEASE_Z = -0.3;

/** which pins touch which (for splits) */
const ADJ = [[1, 2], [0, 2, 3, 4], [0, 1, 4, 5], [1, 4, 6, 7], [1, 2, 3, 5, 7, 8], [2, 4, 8, 9], [3, 7], [3, 4, 6, 8], [4, 5, 7, 9], [5, 8]];

const _ndc = new THREE.Vector2();
const _ray = new THREE.Raycaster();
const _hit = new THREE.Vector3();
const _plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -HAND_Z);

function gauss() { return (Math.random() + Math.random() + Math.random() - 1.5) * 1.15; }
function popcount(m: number) { let n = 0; while (m) { n += m & 1; m >>= 1; } return n; }

/** a split: the head pin down, and what's left in two or more separate groups */
export function isSplit(mask: number) {
  if (mask & 1 || popcount(mask) < 2) return false;
  const seen = new Set<number>();
  let groups = 0;
  for (let k = 0; k < 10; k++) {
    if (!(mask & (1 << k)) || seen.has(k)) continue;
    groups++;
    const st = [k];
    while (st.length) {
      const p = st.pop()!;
      if (seen.has(p)) continue;
      seen.add(p);
      for (const q of ADJ[p]) if (mask & (1 << q) && !seen.has(q)) st.push(q);
    }
  }
  return groups > 1;
}

export class Game {
  phase: Phase = 'menu';
  seats: Seat[] = [];
  countdown = 0;
  /** seconds since the game went live */
  playT = 0;
  best = 0;
  private t = 0;
  private overT = 0;
  private lastBeep = 0;
  private online = false;
  private held = false;
  private sticky = false;
  private flickPeak = 0;
  private samples: { t: number; x: number; y: number }[] = [];
  private down: { x: number; y: number; t: number } | null = null;
  private toldWaiting = false;
  /** last throw, for the test harness */
  lastThrow = { speed: 0, angle: 0, hook: 0, power: 0 };

  onEnd: (s: Standing[]) => void = () => {};
  onToast: (text: string, big?: boolean) => void = () => {};

  constructor(readonly world: World) {
    try { this.best = parseInt(localStorage.getItem(BEST_KEY) || '0', 10) || 0; } catch { /* */ }
    world.createLanes((lane) => {
      lane.onSettled = (mask) => this.settled(lane, mask);
      lane.onBallBack = () => this.atVolume(lane, () => Sfx.ballBack());
      lane.onSweep = () => this.atVolume(lane, () => Sfx.sweep());
    });
    world.phys.onHit = (a, b, force) => {
      const tag = a?.kind !== 'static' && a ? a : b;
      if (!tag) return;
      const byBall = a?.kind === 'ball' || b?.kind === 'ball';
      const pinInvolved = a?.kind === 'pin' || b?.kind === 'pin';
      if (!pinInvolved) return;
      const lane = this.world.lanes[tag.lane];
      this.atVolume(lane, () => Sfx.pin(force, byBall));
      if (byBall && lane.index === this.world.mine && force > 1500) this.world.bump(0.18);
    };
    const el = world.renderer.domElement;
    el.addEventListener('pointerdown', (e) => this.pointerDown(e));
    addEventListener('pointermove', (e) => this.pointerMove(e));
    addEventListener('pointerup', (e) => this.pointerUp(e));
    addEventListener('pointercancel', () => this.cancelHold());
    online.onShot = (m) => this.remoteShot(m);
    online.onRoll = (m) => this.remoteRoll(m);
    this.setupSolo('');
  }

  get me(): Seat | undefined { return this.seats.find((s) => s.kind === 'me'); }
  get myScore() { return this.me?.sheet.total ?? 0; }

  private atVolume(lane: Lane, fn: () => void) {
    const d = Math.abs(lane.index - this.world.mine);
    setFar(d === 0 ? 1 : d === 1 ? 0.28 : 0.14);
    fn();
    setFar(1);
  }

  // ---------------------------------------------------------------- setup

  private seat(lane: number, id: string, name: string, kind: Seat['kind'], skill?: number): Seat {
    const s: Seat = { id, name, kind, lane: this.world.lanes[lane], sheet: new Sheet(), skill, pending: null, queued: null };
    if (kind === 'remote' || kind === 'bot') s.avatar = avatarUrl(name);
    return s;
  }

  /** you on lane 2, a CPU either side, lane 4 open */
  setupSolo(name: string) {
    this.online = false;
    const pool = PIN_NAMES.filter((n) => n !== name);
    const a = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
    const b = pool[Math.floor(Math.random() * pool.length)];
    this.seats = [
      this.seat(0, 'cpu1', a, 'bot', 0.011),
      this.seat(1, 'me', name || 'You', 'me'),
      this.seat(2, 'cpu2', b, 'bot', 0.014),
      this.seat(3, 'empty3', '', 'empty'),
    ];
    this.world.setMine(1, true);
    this.resetLanes();
  }

  /** online: one lane per player in lobby order (two players take the middle lanes) */
  setupOnline(lineup: RoomPlayer[]) {
    if (lineup.length === 1 && lineup[0].id === online.myId) {
      // on your own in a room: play it like solo, but stay "online" so the
      // room's flow (results, ready-up for the next game) still runs
      this.setupSolo(lineup[0].name);
      this.online = true;
      return;
    }
    this.online = true;
    const first = lineup.length <= 2 ? 1 : 0;
    this.seats = [];
    let mine = 1;
    for (let i = 0; i < LANES; i++) {
      const p = lineup[i - first];
      if (!p) { this.seats.push(this.seat(i, 'empty' + i, '', 'empty')); continue; }
      const me = p.id === online.myId;
      if (me) mine = i;
      this.seats.push(this.seat(i, p.id, p.name, me ? 'me' : 'remote'));
    }
    this.world.setMine(mine, true);
    this.resetLanes();
  }

  private resetLanes() {
    for (const s of this.seats) {
      s.sheet.reset();
      s.lane.reset();
      s.pending = null; s.queued = null; s.wait = undefined; s.streak = 0;
      this.world.leds[s.lane.index].clear();
    }
    this.held = false;
    this.down = null;
  }

  // ---------------------------------------------------------------- game flow

  startCountdown() {
    this.resetLanes();
    this.toldWaiting = false;
    this.countdown = COUNTDOWN;
    this.lastBeep = COUNTDOWN + 1;
    this.phase = 'countdown';
    this.world.camMode = 'approach';
    Music.nextRound();
    online.roundLive = this.online;
  }

  toMenu() {
    this.phase = 'menu';
    Music.stop();
    online.roundLive = false;
    this.resetLanes();
    this.world.camMode = 'approach';
  }

  private seatDone(s: Seat) {
    if (s.kind === 'empty') return true;
    if (s.sheet.done) return true;
    // someone who left the room mid-game is done
    if (s.kind === 'remote' && online.lobby && !online.lobby.players.some((p) => p.id === s.id)) return true;
    return false;
  }

  private end() {
    this.phase = 'over';
    this.overT = 0;
    Music.results();
    Sfx.fanfare();
    if (this.myScore > this.best) {
      this.best = this.myScore;
      try { localStorage.setItem(BEST_KEY, String(this.best)); } catch { /* */ }
    }
  }

  private finish() {
    online.roundLive = false;
    if (this.online) online.roundOver();
    const standings = this.seats
      .filter((s) => s.kind !== 'empty')
      .map((s) => ({ name: s.name, score: s.sheet.total, me: s.kind === 'me', bot: s.kind === 'bot' }))
      .sort((a, b) => b.score - a.score);
    this.onEnd(standings);
  }

  // ---------------------------------------------------------------- a ball settles

  private seatOf(lane: Lane) { return this.seats.find((s) => s.lane === lane); }

  private settled(lane: Lane, mask: number) {
    const s = this.seatOf(lane);
    if (!s || s.kind === 'empty') { lane.sweep(true, 0); return; }
    if (s.kind === 'remote') {
      // their word decides it; if it's not in yet, wait for it
      if (s.pending) this.applyRemote(s);
      return;
    }
    const before = lane.standingBefore;
    const left = mask & before;
    const knocked = popcount(before) - popcount(left);
    const firstBall = before === FULL_RACK;
    const rack = s.sheet.add(knocked);
    this.pinsetter(s, rack, left);
    if (s.kind === 'me' && this.online) online.sendRoll(s.sheet.rolls, left, rack, s.sheet.total);
    this.call(s, knocked, firstBall, left, rack);
  }

  /** the call: on the lane's LED screen, and for your own lane a toast and a jingle */
  private call(s: Seat, knocked: number, firstBall: boolean, left: number, rack: Rack) {
    const led = this.world.leds[s.lane.index];
    const me = s.kind === 'me';
    if (firstBall && knocked === 10) {
      s.streak = (s.streak ?? 0) + 1;
      const words = ['STRIKE!', 'STRIKE!', 'DOUBLE!', 'TURKEY!'];
      const w = s.streak < words.length ? words[s.streak] : `${s.streak}-BAGGER!`;
      led.say(w, 'rainbow', 3.4, true);
      if (s.streak === 1 && Math.random() < 0.5) led.say(['BOOM!', 'NAILED IT', 'KABOOM!', 'PERFECT'][Math.floor(Math.random() * 4)], 'pink', 1.8);
      if (me) { this.onToast(w, true); Sfx.strike(); this.world.bump(0.35); }
    } else {
      s.streak = 0;
      if (!firstBall && left === 0) {
        led.say('SPARE!', 'green', 2.8, true);
        if (me) { this.onToast('SPARE!', true); Sfx.spare(); }
      } else if (knocked === 0) {
        const g = s.lane.gutter;
        led.say(g ? 'GUTTER BALL' : 'MISS', 'red', g ? 3 : 2);
        if (me) { this.onToast(g ? 'GUTTER' : 'MISS'); if (g) Sfx.gutter(); }
      } else if (firstBall && isSplit(left)) {
        led.say('SPLIT!', 'pink', 2.4);
        led.say(`${knocked} PINS`, 'amber', 1.6);
        if (me) this.onToast(`${knocked} · SPLIT`);
      } else {
        led.say(knocked === 1 ? '1 PIN' : `${knocked} PINS`, 'amber', 2.2);
        if (firstBall && knocked === 9) led.say('SO CLOSE', 'blue', 1.6);
        else if (firstBall && left) led.say('PICK IT UP', 'blue', 1.6);
        if (me) this.onToast(String(knocked));
      }
    }
    if (rack === 'done') led.say(`FINAL ${s.sheet.total}`, 'blue', 4);
  }

  /** the pinsetter does what the sheet says */
  private pinsetter(s: Seat, rack: Rack, left: number) {
    s.lane.sweep(rack !== 'keep', left, rack === 'done' ? 'off' : 'ready');
  }

  private applyRemote(s: Seat) {
    const m = s.pending!;
    s.pending = null;
    const firstBall = s.lane.standingBefore === FULL_RACK;
    const newRoll = m.rolls.length > s.sheet.rolls.length;
    s.sheet.rolls = m.rolls.slice();
    this.pinsetter(s, m.rack, m.mask);
    if (newRoll) this.call(s, m.rolls[m.rolls.length - 1], firstBall, m.mask, m.rack);
  }

  // ---------------------------------------------------------------- online

  private remoteShot(m: ShotMsg) {
    const s = this.seats.find((x) => x.id === m.from);
    if (!s || s.kind !== 'remote') return;
    if (!s.lane.canBowl) { s.queued = m; return; }
    s.lane.bowl(new THREE.Vector3().fromArray(m.p), new THREE.Vector3().fromArray(m.v), new THREE.Vector3().fromArray(m.w));
  }

  private remoteRoll(m: RollMsg) {
    const s = this.seats.find((x) => x.id === m.from);
    if (!s || s.kind !== 'remote') return;
    s.pending = m;
    // our replay has already settled, or their shot never reached us: act on it now
    if (s.lane.state === 'settled' || (s.lane.state === 'ready' && !s.queued)) this.applyRemote(s);
  }

  // ---------------------------------------------------------------- input

  private pointerDown(e: PointerEvent) {
    if (this.phase !== 'playing') return;
    const now = performance.now();
    if (this.held) {
      if (!this.sticky) return;
      this.sticky = false;
      this.down = { x: e.clientX, y: e.clientY, t: now };
      this.samples = [{ t: now, x: e.clientX, y: e.clientY }];
      return;
    }
    const me = this.me;
    if (!me || !me.lane.take()) return;
    Sfx.pickup();
    this.held = true;
    this.sticky = false;
    this.down = { x: e.clientX, y: e.clientY, t: now };
    this.samples = [{ t: now, x: e.clientX, y: e.clientY }];
    this.placeHand(e.clientX, e.clientY);
  }

  private pointerMove(e: PointerEvent) {
    if (!this.held || !this.down) return;
    const now = performance.now();
    this.samples.push({ t: now, x: e.clientX, y: e.clientY });
    while (this.samples.length > 2 && now - this.samples[0].t > 700) this.samples.shift();
    if (this.sticky) {
      if (e.clientY > this.down.y) { this.down = { x: e.clientX, y: e.clientY, t: now }; this.flickPeak = 0; this.samples = [{ t: now, x: e.clientX, y: e.clientY }]; }
      const vy = this.flickSpeed(now, 60);
      if (vy > STICKY_FLICK) this.flickPeak = Math.max(this.flickPeak, vy);
      const up = (this.down.y - e.clientY) / innerHeight;
      if (this.flickPeak > 0 && (vy < this.flickPeak * 0.35 || up > 0.5)) {
        this.release(now, e.clientX, e.clientY, this.flickPeak * STICKY_PEAK_SCALE);
        return;
      }
    }
    this.placeHand(e.clientX, e.clientY);
  }

  private flickSpeed(now: number, ms: number) {
    let i = this.samples.length - 1;
    while (i > 0 && now - this.samples[i - 1].t < ms) i--;
    const a = this.samples[Math.max(0, i - 1)], z = this.samples[this.samples.length - 1];
    const dt = Math.max(0.008, (z.t - a.t) / 1000);
    return (a.y - z.y) / innerHeight / dt;
  }

  /** the held ball sits under the pointer, on an upright plane in front of you */
  private placeHand(px: number, py: number) {
    const lane = this.me!.lane;
    _ndc.set((px / innerWidth) * 2 - 1, -(py / innerHeight) * 2 + 1);
    _ray.setFromCamera(_ndc, this.world.camera);
    if (!_ray.ray.intersectPlane(_plane, _hit)) return;
    const x0 = laneX(lane.index);
    lane.hand.set(
      THREE.MathUtils.clamp(_hit.x, x0 - HAND_X, x0 + HAND_X),
      THREE.MathUtils.clamp(_hit.y, 0.55, 1.1),
      HAND_Z,
    );
  }

  private cancelHold() {
    if (!this.held) return;
    this.me?.lane.putBack();
    this.held = false;
    this.sticky = false;
    this.down = null;
  }

  private pointerUp(e: PointerEvent) {
    if (!this.held || !this.down || this.sticky) return;
    const now = performance.now();
    // a click (press and let go without moving): the ball sticks to the mouse,
    // and a flick up bowls it
    const moved = Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) / innerHeight;
    if (moved < 0.025 && now - this.down.t < 400) {
      this.sticky = true;
      this.flickPeak = 0;
      this.down = { x: e.clientX, y: e.clientY, t: now };
      this.samples = [{ t: now, x: e.clientX, y: e.clientY }];
      return;
    }
    this.release(now, e.clientX, e.clientY);
  }

  /**
   * Let go: a flick up bowls the ball. How fast and far you flicked sets its
   * speed, the flick's sideways lean its angle, and a curve in the swipe
   * (bowed out to the right, like a hand coming round the ball) puts hook on it.
   */
  private release(now: number, x: number, y: number, vyOverride?: number) {
    const me = this.me;
    if (!me || !this.down) return;
    this.samples.push({ t: now, x, y });
    const H = innerHeight;
    const totalUp = (this.down.y - y) / H;
    let i = this.samples.length - 1;
    while (i > 0 && now - this.samples[i - 1].t < 100) i--;
    const a = this.samples[Math.max(0, i - 1)], z = this.samples[this.samples.length - 1];
    const dt = Math.max(0.016, (z.t - a.t) / 1000);
    const vy = vyOverride ?? (a.y - z.y) / H / dt;
    const vx = vyOverride ? 0 : (z.x - a.x) / H / dt;
    this.sticky = false;
    if (totalUp < 0.06 || vy < 0.35) { this.cancelHold(); return; }
    this.held = false;
    this.down = null;

    // the curve: furthest the path bows from the straight line start-to-end
    const s0 = this.samples[0], s1 = this.samples[this.samples.length - 1];
    let dev = 0;
    if (Math.abs(s1.y - s0.y) > 4) {
      for (const p of this.samples) {
        const k = (p.y - s0.y) / (s1.y - s0.y);
        if (k < 0.05 || k > 0.95) continue;
        const d = (p.x - (s0.x + (s1.x - s0.x) * k)) / H;
        if (Math.abs(d) > Math.abs(dev)) dev = d;
      }
    }
    const hook = Math.abs(dev) < 0.015 ? 0 : THREE.MathUtils.clamp((dev - Math.sign(dev) * 0.015) * 9, -1, 1);
    const power = 0.55 * (vy / IDEAL_SWIPE) + 0.45 * (totalUp / IDEAL_DRAG);
    const speed = THREE.MathUtils.clamp(7.8 * Math.pow(Math.max(0.3, power), 0.5), 4.2, 10.5);
    const angle = THREE.MathUtils.clamp((vx / Math.max(vy, 0.5)) * 0.06, -0.055, 0.055);
    this.lastThrow = { speed, angle, hook, power };
    this.bowlFrom(me, me.lane.hand.x, speed, angle, hook);
  }

  /** start a ball: from `x` at the foul line, at `speed` and `angle`, with `hook` (-1..1, + hooks left) */
  private bowlFrom(s: Seat, x: number, speed: number, angle: number, hook: number) {
    const x0 = laneX(s.lane.index);
    const px = THREE.MathUtils.clamp(x, x0 - LANE_W / 2 + BALL_R + 0.02, x0 + LANE_W / 2 - BALL_R - 0.02);
    const p = new THREE.Vector3(px, BALL_R + 0.003, RELEASE_Z);
    const d = new THREE.Vector3(Math.sin(angle), 0, -Math.cos(angle));
    const v = d.clone().multiplyScalar(speed);
    // a quarter of full forward roll, plus side rotation for the hook
    const roll = new THREE.Vector3(0, 1, 0).cross(d).multiplyScalar(0.25 * speed / BALL_R);
    const w = roll.add(d.clone().multiplyScalar(-hook * 26));
    if (!s.lane.bowl(p, v, w)) return;
    this.atVolume(s.lane, () => setTimeout(() => Sfx.drop(), s.kind === 'me' ? 260 : 700));
    if (s.kind === 'me' && this.online) online.sendShot(p.toArray(), v.toArray(), w.toArray());
  }

  /** a CPU's ball: at the pocket on a full rack, at what's left otherwise */
  private bot(s: Seat) {
    const lane = s.lane;
    const x0 = laneX(lane.index);
    const left = lane.standingBefore;
    let tx = 0.06;
    if (left !== FULL_RACK) {
      // the front-most standing pin, nudged toward the middle of the rest
      let best = -1, sum = 0, n = 0;
      for (let k = 0; k < 10; k++) {
        if (!(left & (1 << k))) continue;
        sum += PIN_SPOTS[k][0]; n++;
        if (best < 0 || PIN_SPOTS[k][1] > PIN_SPOTS[best][1]) best = k;
      }
      tx = n ? PIN_SPOTS[best][0] * 0.6 + (sum / n) * 0.4 : 0;
    }
    const sx = THREE.MathUtils.clamp(tx * 0.4 + gauss() * 0.08, -0.33, 0.33);
    const angle = Math.atan2(tx - sx, -HEAD_PIN_Z) + gauss() * (s.skill ?? 0.012);
    const speed = 7.6 + gauss() * 0.45;
    this.bowlFrom(s, x0 + sx, speed, angle, 0);
  }

  // ---------------------------------------------------------------- frame

  update(dt: number) {
    dt = Math.min(dt, 1 / 20);
    this.t += dt;
    if (this.phase === 'countdown') {
      this.countdown -= dt;
      const n = Math.ceil(this.countdown);
      if (n !== this.lastBeep && n > 0) {
        this.lastBeep = n; Sfx.beep(); this.onToast(String(n), true);
        for (const s of this.seats) if (s.kind !== 'empty') this.world.leds[s.lane.index].say(String(n), 'amber', 0.95);
      }
      if (this.countdown <= 0) {
        this.phase = 'playing';
        this.playT = 0;
        Sfx.beep(true);
        this.onToast('BOWL!', true);
        for (const s of this.seats) if (s.kind !== 'empty') this.world.leds[s.lane.index].say('BOWL!', 'green', 1.6, true);
      }
    } else if (this.phase === 'playing') {
      this.playT += dt;
      if (this.seats.every((s) => this.seatDone(s))) this.end();
      else if (this.me && this.me.sheet.done && !this.toldWaiting && this.me.lane.state === 'off') {
        this.toldWaiting = true;
        this.onToast('Waiting for the others');
      }
    } else if (this.phase === 'over') {
      this.overT += dt;
      if (this.overT > 2.6 && this.overT - dt <= 2.6) this.finish();
    }

    for (const s of this.seats) {
      if (s.kind === 'bot' && this.phase === 'playing' && s.lane.canBowl && !s.sheet.done) {
        s.wait ??= 1.4 + Math.random() * 1.8;
        s.wait -= dt;
        if (s.wait <= 0) { s.wait = undefined; this.bot(s); }
      }
      if (s.kind === 'remote' && s.queued && s.lane.canBowl) {
        const q = s.queued; s.queued = null;
        this.remoteShot(q);
      }
      if (s.kind === 'remote' && s.pending && s.lane.state === 'ready' && !s.queued) this.applyRemote(s);
    }

    this.world.phys.step(dt);
    for (const l of this.world.lanes) l.update(dt);

    // the camera: down the lane with your ball, watch the pins, back for the next
    const mine = this.world.myLane;
    if (mine.state === 'swing' || mine.state === 'rolling') this.world.camMode = 'follow';
    else if (mine.state === 'settled' || mine.state === 'sweep' || (mine.ballMode !== 'rack' && mine.ballMode !== 'hand' && mine.state !== 'off')) this.world.camMode = 'pins';
    else this.world.camMode = 'approach';

    // the rumble: your ball loud, the neighbours' quieter
    let level = 0, gutter = false;
    for (const l of this.world.lanes) {
      if (!l.ballOnLane) continue;
      const d = Math.abs(l.index - this.world.mine);
      const k = d === 0 ? 1 : d === 1 ? 0.22 : 0.1;
      const z = l.ballPos.z;
      level += Math.min(1, l.ballSpeed / 8) * k * (z > HEAD_PIN_Z - 1 ? 1 : 0);
      if (d === 0 && l.gutter) gutter = true;
    }
    Sfx.roll(level, gutter);

    // what the LED screens show between calls
    for (const s of this.seats) {
      const led = this.world.leds[s.lane.index];
      if (s.kind === 'empty') { led.setIdle(`LANE ${s.lane.index + 1}`, 'OPEN', 'blue'); continue; }
      const name = s.kind === 'me' ? 'YOU' : s.name;
      if (this.phase === 'menu') { led.setIdle('PINMATES', `LANE ${s.lane.index + 1}`, 'pink'); continue; }
      const pos = s.sheet.position;
      led.setIdle(name, s.sheet.done ? `FINAL ${s.sheet.total}` : `FRAME ${pos.frame + 1}  ${s.sheet.total}`, 'amber');
    }

  }
}
