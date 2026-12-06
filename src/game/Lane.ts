/**
 * One lane's moving parts: its ten pins, its ball, and its pinsetter.
 *
 * The ball sits on the ball return until someone picks it up; it's bowled by
 * giving it a start point, velocity and spin, then Rapier rolls it down the
 * lane. Once the pins stop moving the lane reports which are still standing,
 * and the pinsetter does what the score sheet says: lift the standing pins,
 * sweep the deadwood into the pit and set them back, or set a fresh rack.
 * Meanwhile the ball comes back up the return.
 */
import * as THREE from 'three';
import { RAPIER, type Phys } from './Phys';
import {
  BALL_MASS, BALL_R, BALL_RG, DECK_END_Z, FULL_RACK, GUTTER_W, HEAD_PIN_Z, LANE_W, OIL_END_Z,
  PIN_CG, PIN_H, PIN_I_ACROSS, PIN_I_AXIS, PIN_MASS, PIN_SPOTS, PIT_FLOOR_Y,
} from './consts';
import { pinHulls, pinOutline } from './models';

export type LaneState = 'ready' | 'held' | 'swing' | 'rolling' | 'settled' | 'sweep' | 'off';
type BallMode = 'rack' | 'hand' | 'swing' | 'lane' | 'gone' | 'return';

export interface LaneShared {
  pinGeo: THREE.BufferGeometry;
  pinMat: THREE.Material;
  ballGeo: THREE.BufferGeometry;
  blob: THREE.Texture;
  barMat: THREE.Material;
  tableMat: THREE.Material;
}

interface Pin {
  body: RAPIER.RigidBody;
  mesh: THREE.Mesh;
  blob: THREE.Mesh;
  /** on the deck, in play (false once swept away) */
  live: boolean;
  /** lifted by the table during a sweep (its body is off; the mesh is carried) */
  kept: boolean;
  /** where it stood when the table picked it up */
  from: THREE.Vector3;
  fromQ: THREE.Quaternion;
}

const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _up = new THREE.Vector3();
const UPRIGHT = { x: 0, y: 0, z: 0, w: 1 };
const _qUp = new THREE.Quaternion();
/** a pin still counts as standing if it leans less than this */
const STAND_COS = Math.cos(THREE.MathUtils.degToRad(11));

const BAR_UP = 1.02;
/** a thinned-out profile of the pin (radius, height), to find its lowest point at any lean */
const PROFILE_PTS = pinOutline().filter((_, i, a) => i % 4 === 0 || i === a.length - 1);
/** the bar drops at the very front of the deck (just behind the LED screens), so nothing's ahead of it */
const BAR_Z0 = HEAD_PIN_Z + 0.8;
/** a pin further up the lane than this is out of play */
const DEAD_Z = BAR_Z0 - 0.06;
/** the bar finishes with its face past the deck edge, so whatever it pushed tips into the pit */
const BAR_Z1 = DECK_END_Z - 0.06;
/** how high the table lifts the standing pins: well clear of the sweep bar */
const LIFT = 0.3;
const SWEEP_TIME = 2.8;
const BAR_Y = 0.105;
/** seconds from the ball dropping into the pit to it rolling back onto the rack */
const RETURN_DELAY = 2.6;
const RETURN_ROLL = 0.85;

const ease = (t: number) => t * t * (3 - 2 * t);
const seg = (t: number, a: number, b: number) => ease(THREE.MathUtils.clamp((t - a) / (b - a), 0, 1));

export class Lane {
  state: LaneState = 'ready';
  readonly group = new THREE.Group();
  readonly pins: Pin[] = [];
  readonly ball: RAPIER.RigidBody;
  private ballCol: RAPIER.Collider;
  readonly ballMesh: THREE.Mesh;
  private ballBlob: THREE.Mesh;
  ballMode: BallMode = 'rack';
  /** where the ball sits on the return, and where it comes up out of the hood */
  readonly rackPos: THREE.Vector3;
  private hoodPos: THREE.Vector3;
  /** the held ball's target (set by the game) */
  readonly hand = new THREE.Vector3();
  private tw = { from: new THREE.Vector3(), to: new THREE.Vector3(), t: 0, dur: 1, arc: 0 };
  private launch: { p: THREE.Vector3; v: THREE.Vector3; w: THREE.Vector3 } | null = null;
  private bar: RAPIER.RigidBody;
  private barMesh: THREE.Mesh;
  private table: THREE.Mesh;
  /** pins standing before the ball now in play */
  standingBefore = FULL_RACK;
  private rollT = 0;
  private pastT = -1;
  private stallT = 0;
  private pitT = -1;
  private goneT = -1;
  private sweepT = -1;
  private sweepFull = true;
  private sweepKeep = 0;
  private sweepThen: LaneState = 'ready';
  private ballSpin = 0;
  /** standing pins held still until a ball is about to arrive */
  private pinsLocked = true;
  /** the ball's weight (lb): 14 for the lane's own, house balls 12 or 16 */
  lb = 14;
  /** the pointer is over this ball on the return (yours, ready to pick up) */
  hover = false;
  /** your ball, waiting for you: it glows a little */
  beckon = false;
  private hoverK = 0;
  /** the ball's lowest point this roll, to tell a gutter ball */
  gutter = false;

  onSettled: (mask: number) => void = () => {};
  onBallBack: () => void = () => {};
  onSweep: () => void = () => {};

  constructor(readonly index: number, readonly x0: number, readonly accent: number, private phys: Phys, sh: LaneShared, ballMat: THREE.Material, rackPos: THREE.Vector3, hoodPos: THREE.Vector3) {
    this.rackPos = rackPos.clone();
    this.hoodPos = hoodPos.clone();
    const w = phys.world;

    // --- pins
    const hulls = pinHulls();
    PIN_SPOTS.forEach(([sx, sz], k) => {
      const body = w.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(x0 + sx, 0.0005, sz)
          .setAdditionalMassProperties(PIN_MASS, { x: 0, y: PIN_CG, z: 0 }, { x: PIN_I_ACROSS, y: PIN_I_AXIS, z: PIN_I_ACROSS }, UPRIGHT)
          .setLinearDamping(0.03)
          .setAngularDamping(0.12)
          .setCanSleep(true),
      );
      for (const h of hulls) {
        const d = RAPIER.ColliderDesc.convexHull(h)!;
        const c = w.createCollider(d.setDensity(0).setFriction(0.4).setRestitution(0.4)
          .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(25), body);
        phys.tags.set(c.handle, { lane: index, kind: 'pin', index: k });
      }
      const mesh = new THREE.Mesh(sh.pinGeo, sh.pinMat);
      mesh.castShadow = true;
      this.group.add(mesh);
      const blob = this.makeBlob(sh.blob, 0.16);
      this.pins.push({ body, mesh, blob, live: true, kept: false, from: new THREE.Vector3(), fromQ: new THREE.Quaternion() });
    });

    // --- ball
    const I = BALL_MASS * BALL_RG * BALL_RG;
    this.ball = w.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(rackPos.x, rackPos.y, rackPos.z)
        .setAdditionalMassProperties(BALL_MASS, { x: 0, y: 0, z: 0 }, { x: I, y: I, z: I }, UPRIGHT)
        .setLinearDamping(0.012)
        .setAngularDamping(0.015)
        .setCcdEnabled(true)
        .setEnabled(false),
    );
    this.ballCol = w.createCollider(
      RAPIER.ColliderDesc.ball(BALL_R).setDensity(0).setFriction(0.04).setRestitution(0.55)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(60),
      this.ball,
    );
    phys.tags.set(this.ballCol.handle, { lane: index, kind: 'ball', index: 0 });
    const bmat = ballMat as THREE.MeshPhysicalMaterial;
    bmat.emissive = new THREE.Color(accent);
    bmat.emissiveIntensity = 0;
    this.ballMesh = new THREE.Mesh(sh.ballGeo, ballMat);
    this.ballMesh.castShadow = true;
    this.ballMesh.position.copy(rackPos);
    this.group.add(this.ballMesh);
    this.ballBlob = this.makeBlob(sh.blob, 0.3);

    // the oil: a skid through the first 40 ft, grip on the dry back end
    phys.before.push(() => {
      if (this.ballMode !== 'lane') return;
      const z = this.ball.translation().z;
      const k = THREE.MathUtils.clamp((OIL_END_Z + 1.5 - z) / 3, 0, 1);
      this.ballCol.setFriction(0.035 + k * 0.17);
    });

    // Pins stand on a small polygon base, and contact jitter on it can build
    // into a rock that tips a pin over with nothing touching it. A real pin
    // standing still is dead still: so a pin that's upright, on the deck and
    // only trembling is stopped and put to sleep. A pin that's genuinely
    // wobbling from a hit leans or moves more than this, and plays out.
    phys.before.push(() => {
      // while the sweep bar is moving, every pin left on the deck stays awake,
      // so the bar shoves it (a sleeping body lets a moving kinematic pass through)
      if (this.sweepT >= 0) {
        if (this.sweepT < 1.65) for (const p of this.pins) if (p.live && !p.kept && p.body.isEnabled()) p.body.wakeUp();
        return;
      }
      // Standing pins are out of the simulation (rock solid) until a ball is
      // about to reach them: then they come in, upright and still on their
      // spots, a moment before it hits.
      if (this.pinsLocked) {
        if (this.ballMode === 'lane' && this.ball.translation().z < HEAD_PIN_Z + 1.4) this.unlockPins();
        return;
      }
      for (const p of this.pins) {
        const b = p.body;
        if (!p.live || p.kept || b.isSleeping() || !b.isEnabled()) continue;
        const r = b.rotation();
        if (r.x * r.x + r.z * r.z > 0.0012) continue;       // leaning over 4 degrees
        if (Math.abs(b.translation().y) > 0.003) continue;   // not standing on the deck surface
        const lv = b.linvel(), av = b.angvel();
        if (lv.x * lv.x + lv.y * lv.y + lv.z * lv.z > 0.0036) continue;   // > 6 cm/s
        if (av.x * av.x + av.y * av.y + av.z * av.z > 0.64) continue;     // > 0.8 rad/s
        b.setLinvel({ x: 0, y: 0, z: 0 }, false);
        b.setAngvel({ x: 0, y: 0, z: 0 }, false);
        b.setRotation({ x: 0, y: r.y, z: 0, w: Math.sqrt(1 - r.y * r.y) }, false);
        // (never b.sleep() here: a pin forced to sleep can still be shoved by
        // its neighbours while its contact with the deck is switched off, and
        // it sinks into the floor. Stilled like this, Rapier sleeps it itself.)
      }
    });

    // Hard limits, so a pin can never go somewhere a real one couldn't: no
    // faster than a pin is ever knocked (about 10 m/s), and a pin that ends up
    // back up the lane, in front of where the sweep bar drops, is out of play:
    // gone, and down.
    phys.before.push(() => {
      for (const p of this.pins) {
        const b = p.body;
        if (!p.live || p.kept || !b.isEnabled() || b.isSleeping()) continue;
        const v = b.linvel();
        const sp = Math.hypot(v.x, v.y, v.z);
        if (sp > 10) b.setLinvel({ x: v.x * 10 / sp, y: v.y * 10 / sp, z: v.z * 10 / sp }, true);
        const w = b.angvel();
        const ws = Math.hypot(w.x, w.y, w.z);
        if (ws > 50) b.setAngvel({ x: w.x * 50 / ws, y: w.y * 50 / ws, z: w.z * 50 / ws }, true);
        // never into the deck: if the pin's lowest point is below the surface
        // and that point is over the deck (not hanging off its back edge into
        // the pit, or over a gutter), lift it out and stop it sinking
        const t = b.translation();
        if (t.z > DECK_END_Z - PIN_H && Math.abs(t.x - this.x0) < LANE_W / 2 + PIN_H) {
          const r = b.rotation();
          // the pin's axis, and the direction across it that points most downward
          const ax = 2 * (r.x * r.y - r.w * r.z), ay = 1 - 2 * (r.x * r.x + r.z * r.z), az = 2 * (r.y * r.z + r.w * r.x);
          const side = Math.sqrt(Math.max(0, 1 - ay * ay));
          let low = Infinity, lh = 0, lr = 0;
          for (const q of PROFILE_PTS) { const y = q.y * ay - q.x * side; if (y < low) { low = y; lh = q.y; lr = q.x; } }
          const under = -(t.y + low);
          if (under > 0.002) {
            // where that lowest point is: up the axis, then out along the downward side
            let px = t.x + ax * lh, pz = t.z + az * lh;
            if (side > 1e-4) { px += lr * (ay * ax) / side; pz += lr * (ay * az) / side; }
            if (pz > DECK_END_Z + 0.01 && Math.abs(px - this.x0) < LANE_W / 2 - 0.005) {
              b.setTranslation({ x: t.x, y: t.y + under, z: t.z }, true);
              const lv = b.linvel();
              if (lv.y < 0) b.setLinvel({ x: lv.x, y: 0, z: lv.z }, true);
            }
          }
        }
        if (t.z > DEAD_Z) {
          p.live = false;
          b.setEnabled(false);
          p.mesh.visible = false;
          p.blob.visible = false;
        }
      }
    });

    // --- the pinsetter's sweep bar (kinematic, so it really pushes the deadwood) and table
    const bw = LANE_W / 2 + GUTTER_W - 0.01;
    this.bar = w.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(x0, BAR_UP, BAR_Z0));
    w.createCollider(RAPIER.ColliderDesc.cuboid(bw, 0.11, 0.025).setFriction(0.2), this.bar);
    // blades that reach down into the gutters, so pins lying there get swept too
    const blade = GUTTER_W / 2 - 0.012;
    for (const sgn of [-1, 1]) {
      // down to the bottom of the half-pipe (the gutter is GUTTER_R deep)
      w.createCollider(RAPIER.ColliderDesc.cuboid(blade, 0.11, 0.025)
        .setTranslation(sgn * (LANE_W / 2 + GUTTER_W / 2), -0.1, 0).setFriction(0.2), this.bar);
    }
    this.barMesh = new THREE.Mesh(new THREE.BoxGeometry(bw * 2, 0.22, 0.05), sh.barMat);
    for (const sgn of [-1, 1]) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(blade * 2, 0.22, 0.05), sh.barMat);
      b.position.set(sgn * (LANE_W / 2 + GUTTER_W / 2), -0.1, 0);
      this.barMesh.add(b);
    }
    this.barMesh.position.set(x0, BAR_UP, BAR_Z0);
    this.group.add(this.barMesh);
    this.table = new THREE.Mesh(new THREE.BoxGeometry(LANE_W * 0.9, 0.05, 1.05), sh.tableMat);
    this.table.position.set(x0, BAR_UP + 0.1, HEAD_PIN_Z - 0.42);
    this.group.add(this.table);

    this.rack(true);
    this.syncMeshes();
  }

  private makeBlob(tex: THREE.Texture, size: number) {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(size, size),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0.8 }),
    );
    m.rotation.x = -Math.PI / 2;
    m.renderOrder = 3;
    this.group.add(m);
    return m;
  }

  /** every pin back on its spot, upright and still (or just the `keep` ones) */
  private rack(full: boolean, keep = FULL_RACK) {
    this.pins.forEach((p, k) => {
      const on = full || !!(keep & (1 << k));
      const [sx, sz] = PIN_SPOTS[k];
      p.body.setTranslation({ x: this.x0 + sx, y: 0, z: sz }, true);
      p.body.setRotation(UPRIGHT, true);
      p.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      p.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      p.body.setEnabled(on);
      p.live = on;
      p.kept = false;
      p.mesh.visible = on;
      p.blob.visible = on;
    });
    this.standingBefore = full ? FULL_RACK : keep;
    // locked: standing pins are held out of the physics until a ball comes
    this.pinsLocked = true;
    for (const p of this.pins) if (p.live) p.body.setEnabled(false);
  }

  /** the ball's nearly there (or the sweep needs them): the standing pins become real pins */
  private unlockPins() {
    if (!this.pinsLocked) return;
    this.pinsLocked = false;
    this.pins.forEach((p, k) => {
      if (!p.live || p.kept) return;
      const [sx, sz] = PIN_SPOTS[k];
      p.body.setEnabled(true);
      p.body.setTranslation({ x: this.x0 + sx, y: 0, z: sz }, true);
      p.body.setRotation(UPRIGHT, true);
      p.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      p.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    });
  }

  /** a fresh game: full rack, ball back on the return */
  reset() {
    this.rack(true);
    this.sweepT = -1;
    this.parkBar();
    this.ball.setEnabled(false);
    this.ballMode = 'rack';
    this.ballMesh.position.copy(this.rackPos);
    this.state = 'ready';
    this.launch = null;
  }

  private parkBar() {
    this.bar.setTranslation({ x: this.x0, y: BAR_UP, z: BAR_Z0 }, true);
    this.bar.setNextKinematicTranslation({ x: this.x0, y: BAR_UP, z: BAR_Z0 });
    this.table.position.y = BAR_UP + 0.1;
  }

  /** which pins are standing now, as a bitmask (bit k = pin k+1) */
  /** pin k is leaning well over (past ~50 deg): falling, not just rocking */
  tilted(k: number) {
    const r = this.pins[k].body.rotation();
    _up.set(0, 1, 0).applyQuaternion(_q.set(r.x, r.y, r.z, r.w));
    return _up.y < 0.65;
  }

  /** how many of the pins in `mask` are clearly down (tipped past 45 deg, off the deck, or gone) */
  downCount(mask: number) {
    let n = 0;
    this.pins.forEach((p, k) => {
      if (!(mask & (1 << k))) return;
      if (!p.live) { n++; return; }
      if (!p.body.isEnabled()) return;
      const t = p.body.translation();
      if (t.y < -0.03 || t.z < DECK_END_Z || Math.abs(t.x - this.x0) > LANE_W / 2 + 0.01) { n++; return; }
      const r = p.body.rotation();
      if (1 - 2 * (r.x * r.x + r.z * r.z) < 0.7) n++;
    });
    return n;
  }

  standingMask() {
    let m = 0;
    this.pins.forEach((p, k) => {
      if (!p.live) return;
      const t = p.body.translation();
      if (t.y < -0.03 || t.z < DECK_END_Z || Math.abs(t.x - this.x0) > LANE_W / 2 + 0.01) return;
      const r = p.body.rotation();
      _up.set(0, 1, 0).applyQuaternion(_q.set(r.x, r.y, r.z, r.w));
      if (_up.y > STAND_COS && t.y < 0.04) m |= 1 << k;
    });
    return m;
  }

  // ---------------------------------------------------------------- the ball

  get canBowl() { return this.state === 'ready' && this.ballMode === 'rack'; }

  /** pick the ball up off the return (it flies to the hand target) */
  take() {
    if (!this.canBowl) return false;
    this.state = 'held';
    this.ballMode = 'hand';
    this.tw.t = 0;
    return true;
  }

  /**
   * Swap your ball (on the return) for a house ball: the house ball becomes
   * the one you bowl, and yours stays where it sat on the tray.
   */
  swapBall(sp: { mesh: THREE.Mesh; lb: number; slot: THREE.Vector3 }) {
    if (!this.canBowl) return;
    const mat = this.ballMesh.material;
    this.ballMesh.material = sp.mesh.material;
    sp.mesh.material = mat;
    [this.lb, sp.lb] = [sp.lb, this.lb];
    const slot = sp.slot.clone();
    const rot = this.ballMesh.rotation.clone();
    this.ballMesh.rotation.copy(sp.mesh.rotation);
    sp.mesh.rotation.copy(rot);
    sp.slot.copy(this.rackPos);
    sp.mesh.position.copy(this.rackPos);
    this.ballMesh.position.copy(slot);
    this.rackPos.copy(slot);
    const m = this.lb * 0.4536;
    const I = m * BALL_RG * BALL_RG;
    this.ball.setAdditionalMassProperties(m, { x: 0, y: 0, z: 0 }, { x: I, y: I, z: I }, UPRIGHT, false);
  }

  /** put the held ball back on the return */
  putBack() {
    if (this.state !== 'held') return;
    this.state = 'ready';
    this.ballMode = 'return';
    this.tw.from.copy(this.ballMesh.position);
    this.tw.to.copy(this.rackPos);
    this.tw.t = 0; this.tw.dur = 0.35; this.tw.arc = 0.08;
  }

  /**
   * Bowl: the ball swings from wherever it is (hand or rack) to `p` on the
   * lane, then leaves with velocity `v` and spin `w`.
   */
  bowl(p: THREE.Vector3, v: THREE.Vector3, w: THREE.Vector3) {
    if (this.state !== 'held' && !this.canBowl) return false;
    const fromRack = this.ballMode === 'rack';
    this.state = 'swing';
    this.ballMode = 'swing';
    this.launch = { p: p.clone(), v: v.clone(), w: w.clone() };
    this.tw.from.copy(this.ballMesh.position);
    this.tw.to.copy(p);
    this.tw.t = 0;
    this.tw.dur = fromRack ? 0.7 : 0.26;
    this.tw.arc = fromRack ? 0.35 : 0.05;
    this.gutter = false;
    return true;
  }

  private release() {
    const L = this.launch!;
    this.ball.setEnabled(true);
    this.ball.setTranslation(L.p, true);
    this.ball.setRotation(UPRIGHT, true);
    this.ball.setLinvel(L.v, true);
    this.ball.setAngvel(L.w, true);
    this.ballMode = 'lane';
    this.state = 'rolling';
    this.rollT = 0; this.pastT = -1; this.stallT = 0; this.pitT = -1; this.goneT = -1;
  }

  /** the ball's position (on the lane, in the hand, wherever it's drawn) */
  get ballPos() { return this.ballMesh.position; }
  get ballSpeed() {
    if (this.ballMode !== 'lane') return 0;
    const v = this.ball.linvel();
    return Math.hypot(v.x, v.z);
  }
  get ballOnLane() { return this.ballMode === 'lane'; }

  // ---------------------------------------------------------------- the pinsetter

  /**
   * After a ball: `full` sets a fresh rack; otherwise the pins in `keep` are
   * lifted, the rest swept away, and the kept ones set back on their spots.
   * `then`: the lane's state afterwards ('off' once the game is over).
   */
  sweep(full: boolean, keep: number, then: LaneState = 'ready') {
    this.state = 'sweep';
    this.sweepT = 0;
    this.sweepFull = full;
    this.sweepKeep = full ? 0 : keep;
    this.sweepThen = then;
    this.unlockPins();
    // The table carries the standing pins: their bodies switch off (so the
    // sweep can't touch them, and nothing can knock them while they hang),
    // and the meshes ride up with it. They're set down as fresh, sleeping pins.
    this.pins.forEach((p, k) => {
      p.kept = !full && !!(keep & (1 << k)) && p.live;
      if (!p.kept) return;
      p.from.copy(p.mesh.position);
      p.fromQ.copy(p.mesh.quaternion);
      p.body.setEnabled(false);
    });
    // the deadwood may be asleep: wake it, so the bar shoves it rather than passing through
    for (const p of this.pins) if (p.live && !p.kept) p.body.wakeUp();
    // a stalled ball on the lane: the pinsetter's not going to reach it, it just goes back
    if (this.ballMode === 'lane') this.dropBall();
    this.onSweep();
  }

  private dropBall() {
    this.ball.setEnabled(false);
    this.ballMode = 'gone';
    this.goneT = 0;
  }

  private stepSweep(dt: number) {
    const before = this.sweepT;
    this.sweepT += dt;
    const t = this.sweepT;
    // The timeline (seconds):
    //   0.00-0.35  table down over the standing pins      (keep)
    //   0.35-0.70  table lifts them clear                  (keep)
    //   0.45-0.95  bar drops in front of the head pin (gently)
    //   0.97-1.50  bar sweeps the deadwood into the pit
    //   1.62       the deadwood (in the pit by now) is gone
    //   1.64-1.90  bar comes forward again, low, under the pins in the table
    //   2.32-2.62  bar lifts at the front, clear of the pins
    //   1.85-2.30  table sets the pins down (a fresh rack, or the kept ones)
    //   2.35-2.80  table back up
    const keep = !this.sweepFull;
    const tableDown = PIN_H + 0.03;
    const up = BAR_UP + 0.1;
    let ty: number;
    if (keep) {
      ty = THREE.MathUtils.lerp(up, tableDown, seg(t, 0, 0.35)) + LIFT * seg(t, 0.35, 0.7);
    } else {
      ty = THREE.MathUtils.lerp(up, tableDown + LIFT, seg(t, 1.5, 1.8));
    }
    ty -= LIFT * seg(t, 1.85, 2.3);
    ty = THREE.MathUtils.lerp(ty, up, seg(t, 2.35, 2.8));
    this.table.position.y = ty;
    const pinBase = ty - tableDown;

    // like a real rake: it sweeps back, comes forward again low along the
    // deck (under the pins up in the table), and only lifts at the front once
    // the pins are down, so it never passes through the table or the pins
    const by = THREE.MathUtils.lerp(BAR_UP, BAR_Y, seg(t, 0.45, 0.95)) + (BAR_UP - BAR_Y) * seg(t, 2.32, 2.62);
    const bz = THREE.MathUtils.lerp(BAR_Z0, BAR_Z1, seg(t, 0.97, 1.5)) - (BAR_Z1 - BAR_Z0) * seg(t, 1.64, 1.9);
    this.bar.setNextKinematicTranslation({ x: this.x0, y: by, z: bz });

    // the deadwood is in the pit now: gone
    if (before < 1.62 && t >= 1.62) {
      for (const p of this.pins) if (!p.kept && p.live) { p.live = false; p.body.setEnabled(false); p.mesh.visible = false; p.blob.visible = false; }
      if (this.sweepFull) {
        // a fresh rack, held up in the table
        this.pins.forEach((p, k) => {
          const [sx, sz] = PIN_SPOTS[k];
          p.from.set(this.x0 + sx, pinBase, sz);
          p.fromQ.identity();
          p.kept = true; p.live = true; p.mesh.visible = true; p.blob.visible = true;
        });
      }
    }
    // (after that, so a fresh rack is drawn in the table the frame it appears)
    this.pins.forEach((p, k) => {
      if (!p.kept) return;
      // carried by the table: straightened up from where it stood, onto its spot
      const [sx, sz] = PIN_SPOTS[k];
      const home = seg(t, 1.85, 2.3);
      p.mesh.position.set(
        THREE.MathUtils.lerp(p.from.x, this.x0 + sx, home),
        Math.max(0, pinBase),
        THREE.MathUtils.lerp(p.from.z, sz, home),
      );
      p.mesh.quaternion.slerpQuaternions(p.fromQ, _qUp, seg(t, 0.35, 0.7));
      p.blob.position.set(p.mesh.position.x, 0.0025, p.mesh.position.z);
      (p.blob.material as THREE.MeshBasicMaterial).opacity = 0.75 * Math.max(0, 1 - pinBase * 4);
    });

    if (t >= 2.3 && before < 2.3) {
      // set down: upright, still, back to being ordinary pins
      this.rack(false, this.sweepFull ? FULL_RACK : this.sweepKeep);
    }
    if (t >= SWEEP_TIME) {
      this.sweepT = -1;
      this.parkBar();
      this.state = this.sweepThen;
    }
  }

  // ---------------------------------------------------------------- frame

  update(dt: number) {
    // tweens: the hand, the swing, the ball return
    const tw = this.tw;
    if (this.ballMode === 'hand') {
      tw.t = Math.min(1, tw.t + dt / 0.22);
      if (tw.t < 1) this.ballMesh.position.lerp(this.hand, ease(tw.t));
      else this.ballMesh.position.lerp(this.hand, 1 - Math.exp(-dt * 30));
      this.ballMesh.rotation.x -= dt * 0.6;
    } else if (this.ballMode === 'swing' || this.ballMode === 'return') {
      tw.t = Math.min(1, tw.t + dt / tw.dur);
      const k = this.ballMode === 'swing' ? tw.t * tw.t : ease(tw.t);
      this.ballMesh.position.lerpVectors(tw.from, tw.to, k);
      this.ballMesh.position.y += Math.sin(Math.PI * tw.t) * tw.arc;
      this.ballMesh.rotation.x -= dt * (this.ballMode === 'return' ? 14 : 4);
      if (tw.t >= 1) {
        if (this.ballMode === 'swing') this.release();
        else {
          this.ballMode = 'rack';
          this.ballMesh.position.copy(this.rackPos);
          this.onBallBack();
        }
      }
    }

    // on the return: lift and glow when hovered, a slow pulse while it waits for you
    const want = this.ballMode === 'rack' && this.state === 'ready' ? (this.hover ? 1 : 0) : 0;
    this.hoverK += (want - this.hoverK) * Math.min(1, dt * 14);
    const bm = this.ballMesh.material as THREE.MeshPhysicalMaterial;
    const pulse = this.beckon && this.ballMode === 'rack' && this.state === 'ready' ? 0.12 + 0.1 * Math.sin(performance.now() / 260) : 0;
    bm.emissiveIntensity = pulse + this.hoverK * 0.75;
    if (this.ballMode === 'rack') {
      this.ballMesh.position.copy(this.rackPos);
      this.ballMesh.position.y += this.hoverK * 0.035;
      this.ballMesh.rotation.y += dt * this.hoverK * 2.5;
    }
    if (this.state === 'rolling') this.watchRoll(dt);
    if (this.sweepT >= 0) this.stepSweep(dt);

    // the ball comes back up the return
    if (this.ballMode === 'gone') {
      this.goneT += dt;
      if (this.goneT >= RETURN_DELAY && this.state !== 'rolling') {
        this.ballMode = 'return';
        tw.from.copy(this.hoodPos);
        tw.to.copy(this.rackPos);
        tw.t = 0; tw.dur = RETURN_ROLL; tw.arc = 0;
      }
    }
    if (this.state === 'ready' && this.ballMode !== 'rack' && this.ballMode !== 'return') {
      // shouldn't happen, but never leave a lane without its ball
      if (this.ballMode === 'gone' && this.goneT < RETURN_DELAY) { /* on its way */ }
    }
    this.syncMeshes();
  }

  private watchRoll(dt: number) {
    this.rollT += dt;
    const p = this.ball.translation();
    const v = this.ball.linvel();
    const sp = Math.hypot(v.x, v.y, v.z);
    if (p.y < -0.02 && p.z > DECK_END_Z && Math.abs(p.x - this.x0) > LANE_W / 2) this.gutter = true;
    if (this.pastT < 0) {
      if (p.z < HEAD_PIN_Z + 0.25 || p.y < PIT_FLOOR_Y + 0.2) this.pastT = 0;
      // a ball that dies on the lane
      if (sp < 0.12) { this.stallT += dt; if (this.stallT > 0.8) this.pastT = 0; } else this.stallT = 0;
      if (this.rollT > 14) this.pastT = 0;
    } else {
      this.pastT += dt;
    }
    // in the pit: it drops out of sight and heads for the return
    if (this.ballMode === 'lane' && p.z < DECK_END_Z - 0.05 && p.y < -0.04) {
      if (this.pitT < 0) this.pitT = 0;
      this.pitT += dt;
      if (this.pitT > 0.35) this.dropBall();
    }
    if (this.pastT >= 0) {
      const still = this.pins.every((pin) => {
        if (!pin.live || pin.body.isSleeping()) return true;
        const lv = pin.body.linvel(), av = pin.body.angvel();
        return Math.hypot(lv.x, lv.y, lv.z) < 0.06 && Math.hypot(av.x, av.y, av.z) < 0.35;
      });
      if ((this.pastT > 1.5 && still) || this.pastT > 4.6) {
        this.state = 'settled';
        this.onSettled(this.standingMask());
      }
    }
  }

  private syncMeshes() {
    for (const p of this.pins) {
      if (!p.mesh.visible || p.kept) continue;
      const t = p.body.translation(), r = p.body.rotation();
      p.mesh.position.set(t.x - this.group.position.x, t.y, t.z);
      p.mesh.quaternion.set(r.x, r.y, r.z, r.w);
      // the contact shadow: under the pin's middle, fading as it lifts or falls
      _v.set(0, PIN_CG, 0).applyQuaternion(p.mesh.quaternion).add(p.mesh.position);
      p.blob.position.set(_v.x, 0.0025, _v.z);
      const lift = Math.max(0, t.y);
      const flat = Math.abs(_up.set(0, 1, 0).applyQuaternion(p.mesh.quaternion).y);
      p.blob.visible = t.y > -0.05 && t.z > DECK_END_Z;
      (p.blob.material as THREE.MeshBasicMaterial).opacity = 0.75 * Math.max(0, 1 - lift * 4);
      p.blob.scale.set(1 + (1 - flat) * 0.6, 1 + (1 - flat) * 1.6, 1);
      p.blob.rotation.z = -Math.atan2(_v.x - t.x, _v.z - t.z);
    }
    if (this.ballMode === 'lane') {
      const t = this.ball.translation(), r = this.ball.rotation();
      this.ballMesh.position.set(t.x, t.y, t.z);
      this.ballMesh.quaternion.set(r.x, r.y, r.z, r.w);
    }
    this.ballMesh.visible = this.ballMode !== 'gone';
    const bp = this.ballMesh.position;
    const onLane = this.ballMode === 'lane' && bp.y < 0.5 && bp.y > -0.05 && bp.z > DECK_END_Z;
    this.ballBlob.visible = onLane;
    if (onLane) {
      this.ballBlob.position.set(bp.x, 0.0025, bp.z);
      (this.ballBlob.material as THREE.MeshBasicMaterial).opacity = 0.85 * Math.max(0, 1 - (bp.y - BALL_R) * 6);
    }
    this.barMesh.position.copy(this.bar.translation() as THREE.Vector3Like);
    void this.ballSpin;
  }
}
