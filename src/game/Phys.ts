/**
 * The Rapier world for the whole centre: every lane's bed, gutters, kickbacks
 * and pit, and every lane's pins and ball. Small fixed steps (240 Hz), so a
 * 7 m/s ball moves 3 cm a step and pin-on-pin hits resolve cleanly.
 *
 * Physical values (masses, inertias, friction and restitution) follow real
 * equipment; the oil pattern is the ball's friction, which changes with how
 * far down the lane it is.
 */
import RAPIER from '@dimforge/rapier3d-compat';

export { RAPIER };

export const STEP = 1 / 240;
const MAX_STEPS = 12;

export type BodyKind = 'ball' | 'pin' | 'static';
export interface BodyTag { lane: number; kind: BodyKind; index: number }

export class Phys {
  readonly world: RAPIER.World;
  private queue = new RAPIER.EventQueue(true);
  private acc = 0;
  /** run before every step (the ball's oil friction, kinematic moves) */
  readonly before: (() => void)[] = [];
  /** collider handle -> what it is, for sounds */
  readonly tags = new Map<number, BodyTag>();
  onHit: (a: BodyTag | undefined, b: BodyTag | undefined, force: number) => void = () => {};

  constructor() {
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = STEP;
    const ip = this.world.integrationParameters;
    ip.numSolverIterations = 6;
  }

  /** advance by `dt` of wall-clock time in fixed steps; returns how many steps ran */
  step(dt: number) {
    this.acc += Math.min(dt, 0.1);
    let n = 0;
    while (this.acc >= STEP && n < MAX_STEPS) {
      for (const f of this.before) f();
      this.world.step(this.queue);
      this.queue.drainContactForceEvents((e) => {
        this.onHit(this.tags.get(e.collider1()), this.tags.get(e.collider2()), e.totalForceMagnitude());
      });
      this.acc -= STEP;
      n++;
    }
    if (n === MAX_STEPS) this.acc = 0; // a long stall: don't try to catch up
    return n;
  }

  fixedBody() { return this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed()); }

  /** a static box (centre, half-extents) */
  box(body: RAPIER.RigidBody, cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, friction = 0.35, restitution = 0.2) {
    return this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz).setFriction(friction).setRestitution(restitution),
      body,
    );
  }

  trimesh(body: RAPIER.RigidBody, pos: Float32Array, idx: Uint32Array, friction = 0.25, restitution = 0.2) {
    return this.world.createCollider(
      RAPIER.ColliderDesc.trimesh(pos, idx).setFriction(friction).setRestitution(restitution),
      body,
    );
  }
}
