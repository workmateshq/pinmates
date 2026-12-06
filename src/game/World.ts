/**
 * Renderer, scene, camera and the bowling centre: four 60 ft lanes side by
 * side, their gutters, kickbacks, pits and masking units, two ball returns,
 * overhead score monitors, and the neon.
 *
 * The look: dark, lit by pink, green and blue neon. The lanes are waxed maple,
 * so they get a real mirror reflection (a Reflector, blurred a touch) on top
 * of a clear-coated wood material, and the neon tubes are area lights so they
 * streak down the lane like the real thing. Bloom makes the neon glow.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import {
  ACCENTS, APPROACH_Z, BALL_R, CAMERA, CAP_W, DECK_END_Z, GUTTER_R, GUTTER_W, HEAD_PIN_Z, KICKBACK_Z,
  LANE_PITCH, LANE_W, LANES, NEON, PIN_H, PIT_BACK_Z, PIT_FLOOR_Y, RETURN_Z, laneX,
} from './consts';
import { Phys } from './Phys';
import { Lane, type LaneShared } from './Lane';
import { LedScreen } from './Led';
import { halfPipe, pinGeometry } from './models';
import { approachTexture, ballTexture, blobTexture, carpetTexture, laneNumberTexture, laneTexture } from './textures';

const HALL_HALF = 2 * LANE_PITCH + 1.35;
const CEIL = 3.4;
const MASK_Z = HEAD_PIN_Z + 0.9;
const MASK_BOTTOM = 0.88;
/** where the camera parks to watch the pins (a few metres short of them) */
const PINS_CAM_Z = HEAD_PIN_Z + 4.8;

const css = (n: number) => '#' + n.toString(16).padStart(6, '0');

/** a spare house ball sitting on a return */
export interface Spare { mesh: THREE.Mesh; kg: number; pair: number; slot: THREE.Vector3; hoverK: number }

export type CamMode = 'approach' | 'follow' | 'pins';

/** Unity-style critically damped smoothing, per component */
function smoothDamp(cur: THREE.Vector3, target: THREE.Vector3, vel: THREE.Vector3, smooth: number, dt: number) {
  const o = 2 / Math.max(0.0001, smooth);
  const x = o * dt;
  const e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  for (const k of ['x', 'y', 'z'] as const) {
    const change = cur[k] - target[k];
    const temp = (vel[k] + o * change) * dt;
    vel[k] = (vel[k] - o * temp) * e;
    cur[k] = target[k] + (change + temp) * e;
  }
}

/** the reflection on the waxed wood: blurred a touch, stronger at grazing angles, lanes only */
const GLOSS_SHADER = {
  name: 'LaneGloss',
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
    strength: { value: 0.5 },
    pitch: { value: LANE_PITCH },
    laneHalf: { value: LANE_W / 2 },
    blur: { value: 0.0035 },
  },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 vUv;
    varying vec3 vWorld;
    void main() {
      vUv = textureMatrix * vec4(position, 1.0);
      vec4 w = modelMatrix * vec4(position, 1.0);
      vWorld = w.xyz;
      gl_Position = projectionMatrix * viewMatrix * w;
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float strength;
    uniform float pitch;
    uniform float laneHalf;
    uniform float blur;
    varying vec4 vUv;
    varying vec3 vWorld;
    void main() {
      // lanes only: past the foul line, mask out the gutters and capping
      float off = (fract(vWorld.x / pitch + 0.5) - 0.5) * pitch;
      float onLane = vWorld.z > 0.0 ? 0.55 : 1.0 - smoothstep(laneHalf - 0.01, laneHalf, abs(off));
      if (onLane <= 0.0) discard;
      vec3 eye = normalize(cameraPosition - vWorld);
      float fres = 0.12 + 0.88 * pow(1.0 - abs(eye.y), 4.0);
      // a soft 5-tap blur, wider further down the lane (the wax isn't a perfect mirror)
      float b = blur * vUv.w * (1.0 + clamp(-vWorld.z * 0.05, 0.0, 1.5));
      vec4 c = texture2DProj(tDiffuse, vUv) * 0.4;
      c += texture2DProj(tDiffuse, vUv + vec4(b, 0.0, 0.0, 0.0)) * 0.15;
      c += texture2DProj(tDiffuse, vUv - vec4(b, 0.0, 0.0, 0.0)) * 0.15;
      c += texture2DProj(tDiffuse, vUv + vec4(0.0, b * 2.0, 0.0, 0.0)) * 0.15;
      c += texture2DProj(tDiffuse, vUv - vec4(0.0, b * 2.0, 0.0, 0.0)) * 0.15;
      gl_FragColor = vec4(c.rgb * strength * fres * onLane, 1.0);
    }`,
};

export class World {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(50, 1, 0.05, 90);
  readonly phys = new Phys();
  readonly lanes: Lane[] = [];
  readonly leds: LedScreen[] = [];
  /** house balls on the returns you can swap yours for */
  readonly spares: Spare[] = [];
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private reflector: Reflector;
  private deckSpots: THREE.SpotLight[] = [];
  /** which lane the camera belongs to */
  mine = 1;
  camMode: CamMode = 'approach';
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private camVel = new THREE.Vector3();
  private lookVel = new THREE.Vector3();
  private shake = 0;
  private neonMats: { m: THREE.MeshStandardMaterial; base: number; phase: number }[] = [];

  constructor(host: HTMLElement) {
    const r = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 0.9;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    host.appendChild(r.domElement);
    this.renderer = r;
    RectAreaLightUniformsLib.init();

    this.scene.background = new THREE.Color(0x04030a);
    this.scene.fog = new THREE.Fog(0x04030a, 26, 60);
    this.scene.environment = this.neonEnvironment();
    this.scene.environmentIntensity = 0.35;

    this.buildHall();
    this.buildLanes();
    this.buildMasking();
    this.buildReturns();
    this.buildLights();

    // the waxed-lane reflection, over every lane and approach
    const w = HALL_HALF * 2, len = APPROACH_Z - DECK_END_Z;
    this.reflector = new Reflector(new THREE.PlaneGeometry(w, len), {
      textureWidth: 512, textureHeight: 512, clipBias: 0.002, shader: GLOSS_SHADER as any,
    });
    const rm = this.reflector.material as THREE.ShaderMaterial;
    rm.transparent = true;
    rm.blending = THREE.AdditiveBlending;
    rm.depthWrite = false;
    this.reflector.rotation.x = -Math.PI / 2;
    this.reflector.position.set(0, 0.0012, (APPROACH_Z + DECK_END_Z) / 2);
    this.reflector.renderOrder = 2;
    this.scene.add(this.reflector);

    this.composer = new EffectComposer(r);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.42, 0.32, 0.86);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.setMine(1, true);
    addEventListener('resize', () => this.resize());
    this.resize();
  }

  /** reflections for the balls and pins: a dark room with neon strips */
  private neonEnvironment() {
    const env = new THREE.Scene();
    const room = new THREE.Mesh(new THREE.BoxGeometry(20, 8, 40), new THREE.MeshBasicMaterial({ color: 0x07060d, side: THREE.BackSide }));
    env.add(room);
    const strip = (color: number, x: number, y: number, z: number, w: number, h: number, d: number, k = 1) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(k) }));
      m.position.set(x, y, z);
      env.add(m);
    };
    strip(NEON.pink, -3, 3.8, 0, 0.3, 0.1, 30, 3);
    strip(NEON.green, 0, 3.8, 0, 0.3, 0.1, 30, 3);
    strip(NEON.blue, 3, 3.8, 0, 0.3, 0.1, 30, 3);
    strip(0xffffff, 0, 3.9, -6, 6, 0.1, 1.2, 2);
    strip(NEON.blue, -9.8, 2, 0, 0.1, 0.2, 30, 2);
    strip(NEON.pink, 9.8, 2, 0, 0.1, 0.2, 30, 2);
    strip(0xfff1dc, 0, 1, -19, 8, 0.4, 0.2, 2.5);
    const pm = new THREE.PMREMGenerator(this.renderer);
    return pm.fromScene(env, 0.02).texture;
  }

  /** an emissive neon tube material (brightness can pulse) */
  private neon(color: number, k = 2.2, phase = -1) {
    const m = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: color, emissiveIntensity: k, roughness: 0.4 });
    if (phase >= 0) this.neonMats.push({ m, base: k, phase });
    return m;
  }

  private tube(color: number, a: THREE.Vector3, b: THREE.Vector3, r = 0.014, k = 2.4) {
    const d = b.clone().sub(a);
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, d.length(), 8, 1), this.neon(color, k));
    m.position.copy(a).add(b).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
    this.scene.add(m);
    return m;
  }

  // ---------------------------------------------------------------- the hall

  private buildHall() {
    const s = this.scene;
    // carpet everywhere off the lanes
    const cp = carpetTexture();
    for (const t of [cp.map, cp.glow]) t.repeat.set(10, 12);
    const carpet = new THREE.Mesh(
      new THREE.PlaneGeometry(HALL_HALF * 2 + 6, 20),
      new THREE.MeshStandardMaterial({ map: cp.map, emissiveMap: cp.glow, emissive: 0xffffff, emissiveIntensity: 0.35, roughness: 0.95 }),
    );
    carpet.rotation.x = -Math.PI / 2;
    carpet.position.set(0, -0.004, APPROACH_Z + 9.5);
    carpet.receiveShadow = true;
    s.add(carpet);

    const wallMat = new THREE.MeshStandardMaterial({ color: 0x06050b, roughness: 1 });
    const ceilMat = new THREE.MeshStandardMaterial({ color: 0x06050c, roughness: 1 });
    const len = APPROACH_Z + 8 - (PIT_BACK_Z - 1);
    const midZ = (APPROACH_Z + 8 + PIT_BACK_Z - 1) / 2;
    // side walls, floor strips beside the outer lanes, ceiling, back wall
    for (const sgn of [-1, 1]) {
      const wall = new THREE.Mesh(new THREE.PlaneGeometry(len, CEIL + 0.5), wallMat);
      wall.rotation.y = -sgn * Math.PI / 2;
      wall.position.set(sgn * HALL_HALF, CEIL / 2 - 0.25, midZ);
      s.add(wall);
      const side = new THREE.Mesh(new THREE.PlaneGeometry(HALL_HALF - 2 * LANE_PITCH, len), new THREE.MeshStandardMaterial({ color: 0x0b0914, roughness: 0.7 }));
      side.rotation.x = -Math.PI / 2;
      side.position.set(sgn * (2 * LANE_PITCH + (HALL_HALF - 2 * LANE_PITCH) / 2), 0.001, midZ);
      s.add(side);
      // neon strips along the top and bottom of each wall
      this.wallLine(sgn * (HALL_HALF - 0.04), CEIL - 0.06, sgn < 0 ? NEON.pink : NEON.blue, 3.4, 0.026);
      this.wallLine(sgn * (HALL_HALF - 0.04), 0.05, NEON.green);
    }
    // golden yellow across the far end, joining the pink and blue strips' ends
    // (it runs across the view, far off: a thin tube there is under a pixel
    // and shimmers as the camera moves, so it's thicker, and its glow is a
    // soft band from a mipmapped texture, which filters steadily at a distance)
    const ya = new THREE.Vector3(-(HALL_HALF - 0.04), CEIL - 0.07, MASK_Z), yb = new THREE.Vector3(HALL_HALF - 0.04, CEIL - 0.07, MASK_Z);
    this.tube(0xffae00, ya, yb, 0.045, 2.6);
    s.add(this.glowBand(0xffae00, HALL_HALF * 2 - 0.08, 0.5, new THREE.Vector3(0, CEIL - 0.07, MASK_Z + 0.06)));
    const ceil = new THREE.Mesh(new THREE.PlaneGeometry(HALL_HALF * 2, len), ceilMat);
    ceil.rotation.x = Math.PI / 2;
    ceil.position.set(0, CEIL, midZ);
    s.add(ceil);
    const back = new THREE.Mesh(new THREE.PlaneGeometry(HALL_HALF * 2, CEIL + 1), wallMat);
    back.position.set(0, CEIL / 2, PIT_BACK_Z - 1);
    s.add(back);
    this.fairyLights();

  }

  /**
   * The ceiling lights: small warm recessed downlights in an even grid, each a
   * glowing lens in a dark trim ring, flush with the ceiling.
   */
  private fairyLights() {
    const spots: THREE.Vector3[] = [];
    const nx = 13;
    for (let z = 4.2; z > MASK_Z + 0.4; z -= 1.1) {
      for (let i = 0; i < nx; i++) {
        const x = -HALL_HALF + 0.45 + (i / (nx - 1)) * (HALL_HALF * 2 - 0.9);
        spots.push(new THREE.Vector3(x, CEIL - 0.004, z));
      }
    }
    // a soft round glow (a texture with mipmaps, so small far-off lights
    // filter smoothly instead of shimmering as the camera moves)
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grd.addColorStop(0, 'rgba(255,236,205,1)');
    grd.addColorStop(0.28, 'rgba(255,214,160,0.95)');
    grd.addColorStop(0.42, 'rgba(255,190,120,0.25)');
    grd.addColorStop(1, 'rgba(255,180,110,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const lens = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.16, 0.16),
      new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(1.15, 1.15, 1.15), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }), spots.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
    const one = new THREE.Vector3(1, 1, 1);
    spots.forEach((p, i) => { m.compose(p, q, one); lens.setMatrixAt(i, m); });
    this.scene.add(lens);
  }

  /** a straight neon line along a side wall: steady, with a soft halo round it */
  private wallLine(x: number, y: number, color: number, k = 2.6, r = 0.018) {
    this.neonLine(new THREE.Vector3(x, y, APPROACH_Z + 2), new THREE.Vector3(x, y, MASK_Z), color, k, r);
  }

  /** a soft horizontal band of glow (a vertical gradient with mipmaps), facing up the hall */
  private glowBand(color: number, w: number, h: number, at: THREE.Vector3) {
    const c = document.createElement('canvas');
    c.width = 4; c.height = 64;
    const g = c.getContext('2d')!;
    const grd = g.createLinearGradient(0, 0, 0, 64);
    grd.addColorStop(0, 'rgba(255,255,255,0)');
    grd.addColorStop(0.5, 'rgba(255,255,255,0.55)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd; g.fillRect(0, 0, 4, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ map: tex, color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
    m.position.copy(at);
    return m;
  }

  /** a straight neon tube from `a` to `b`: steady, with a soft halo round it */
  private neonLine(a: THREE.Vector3, b: THREE.Vector3, color: number, k: number, r: number) {
    this.tube(color, a, b, r, k);
    const halo = new THREE.Mesh(new THREE.CylinderGeometry(r * 4, r * 4, a.distanceTo(b), 12, 1, true),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false }));
    halo.position.copy(a).add(b).multiplyScalar(0.5);
    halo.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    this.scene.add(halo);
  }

  // ---------------------------------------------------------------- lanes

  private buildLanes() {
    const s = this.scene, p = this.phys;
    const fixed = p.fixedBody();
    const laneTex = laneTexture();
    const laneMat = new THREE.MeshPhysicalMaterial({
      map: laneTex, roughness: 0.32, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.05,
      envMapIntensity: 0.6,
    });
    const gutterMat = new THREE.MeshStandardMaterial({ color: 0x1b1d28, metalness: 0.75, roughness: 0.3, side: THREE.DoubleSide });
    const capMat = new THREE.MeshPhysicalMaterial({ color: 0x07070c, roughness: 0.2, clearcoat: 1, clearcoatRoughness: 0.08 });
    const kickMat = new THREE.MeshStandardMaterial({ color: 0x0d0b15, roughness: 0.5, metalness: 0.2 });
    const pitMat = new THREE.MeshStandardMaterial({ color: 0x020203, roughness: 1 });

    const laneLen = -DECK_END_Z;
    const half = LANE_W / 2 + GUTTER_W;
    for (let i = 0; i < LANES; i++) {
      const x0 = laneX(i);
      // the lane bed
      const lane = new THREE.Mesh(new THREE.PlaneGeometry(LANE_W, laneLen), laneMat);
      lane.rotation.x = -Math.PI / 2;
      lane.position.set(x0, 0, DECK_END_Z / 2);
      lane.receiveShadow = true;
      s.add(lane);
      p.box(fixed, x0, -0.05, DECK_END_Z / 2, LANE_W / 2, 0.05, laneLen / 2, 0.35, 0.2);
      // the lane number, inlaid in the boards just past the foul line
      const num = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.4),
        new THREE.MeshPhysicalMaterial({ map: laneNumberTexture(i + 1), transparent: true, depthWrite: false, roughness: 0.3, clearcoat: 1 }));
      num.rotation.x = -Math.PI / 2;
      num.position.set(x0, 0.0006, -0.75);
      num.renderOrder = 1;
      s.add(num);
      // the approach
      const appMat = new THREE.MeshPhysicalMaterial({ map: approachTexture(LANE_PITCH, APPROACH_Z, i + 1, css(ACCENTS[i])), roughness: 0.45, clearcoat: 0.7, clearcoatRoughness: 0.15 });
      const app = new THREE.Mesh(new THREE.PlaneGeometry(LANE_PITCH, APPROACH_Z), appMat);
      app.rotation.x = -Math.PI / 2;
      app.position.set(x0, 0, APPROACH_Z / 2);
      app.receiveShadow = true;
      s.add(app);
      p.box(fixed, x0, -0.05, APPROACH_Z / 2, LANE_PITCH / 2, 0.05, APPROACH_Z / 2);

      for (const sgn of [-1, 1]) {
        // gutter: a half pipe, to the pit
        const xc = x0 + sgn * (LANE_W / 2 + GUTTER_R);
        const hp = halfPipe(xc, GUTTER_R, 0, DECK_END_Z, 18, 24);
        p.trimesh(fixed, hp.pos, hp.idx, 0.25, 0.2);
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(hp.pos, 3));
        g.setIndex(new THREE.BufferAttribute(hp.idx, 1));
        g.computeVertexNormals();
        const gm = new THREE.Mesh(g, gutterMat);
        gm.receiveShadow = true;
        s.add(gm);
        const xo = x0 + sgn * half;
        // capping up to the kickbacks, and a guard so a jumping ball stays in its gutter
        p.box(fixed, xo + sgn * CAP_W / 4, -0.1, KICKBACK_Z / 2, CAP_W / 4, 0.125, -KICKBACK_Z / 2);
        p.box(fixed, xo + sgn * 0.004, 0.09, KICKBACK_Z / 2, 0.004, 0.09, -KICKBACK_Z / 2);
        // kickbacks, from just before the head pin to the back of the pit
        const kz = (KICKBACK_Z + PIT_BACK_Z) / 2, kl = KICKBACK_Z - PIT_BACK_Z;
        const ky = (PIT_FLOOR_Y + 0.64) / 2, kh = 0.64 - PIT_FLOOR_Y;
        p.box(fixed, xo + sgn * 0.04, ky, kz, 0.04, kh / 2, kl / 2, 0.5, 0.65);
        const kick = new THREE.Mesh(new THREE.BoxGeometry(0.08, kh, kl), kickMat);
        kick.position.set(xo + sgn * 0.04, ky, kz);
        s.add(kick);
      }
      // the pit: floor and the black curtain at the back
      p.box(fixed, x0, PIT_FLOOR_Y - 0.05, (DECK_END_Z + PIT_BACK_Z) / 2, half, 0.05, (DECK_END_Z - PIT_BACK_Z) / 2, 0.8, 0.08);
      p.box(fixed, x0, (PIT_FLOOR_Y + 1.1) / 2, PIT_BACK_Z - 0.05, half, (1.1 - PIT_FLOOR_Y) / 2, 0.05, 0.6, 0.04);
      // a lid over the pin deck, so a flying pin can't leave
      p.box(fixed, x0, MASK_BOTTOM + 0.12, (MASK_Z + PIT_BACK_Z) / 2, half, 0.05, (MASK_Z - PIT_BACK_Z) / 2);
      const pit = new THREE.Mesh(new THREE.BoxGeometry(half * 2, 0.02, DECK_END_Z - PIT_BACK_Z), pitMat);
      pit.position.set(x0, PIT_FLOOR_Y, (DECK_END_Z + PIT_BACK_Z) / 2);
      s.add(pit);
      const curtain = new THREE.Mesh(new THREE.PlaneGeometry(half * 2, 1.2 - PIT_FLOOR_Y), pitMat);
      curtain.position.set(x0, (1.2 + PIT_FLOOR_Y) / 2, PIT_BACK_Z);
      s.add(curtain);
      // the deck's front face down into the pit
      const face = new THREE.Mesh(new THREE.PlaneGeometry(LANE_W, -PIT_FLOOR_Y), pitMat);
      face.rotation.y = Math.PI;
      face.position.set(x0, PIT_FLOOR_Y / 2, DECK_END_Z - 0.001);
      s.add(face);
    }
    // capping strips between the lanes (and outside the outer ones), with a neon LED line
    for (let i = 0; i <= LANES; i++) {
      const x = laneX(0) - LANE_PITCH / 2 + i * LANE_PITCH;
      const w = i === 0 || i === LANES ? CAP_W / 2 : CAP_W;
      const cx = i === 0 ? x + CAP_W / 4 : i === LANES ? x - CAP_W / 4 : x;
      const cap = new THREE.Mesh(new THREE.BoxGeometry(w, 0.05, -KICKBACK_Z), capMat);
      cap.position.set(cx, 0.0, KICKBACK_Z / 2);
      s.add(cap);
    }
    // the foul line lights: little neon dashes on the capping
    void BALL_R;
  }

  private buildMasking() {
    const s = this.scene;
    const W = 2 * HALL_HALF;
    // a dot-matrix LED screen over each lane (it also hides the pinsetter)
    for (let i = 0; i < LANES; i++) {
      const led = new LedScreen(LANE_W + 2 * GUTTER_W - 0.04, 0.47);
      led.mesh.position.set(laneX(i), MASK_BOTTOM + 0.235 + 0.01, MASK_Z);
      s.add(led.mesh);
      this.leds.push(led);
    }
    // underside, dark, and the warm pin light along the bottom edge
    const under = new THREE.Mesh(new THREE.PlaneGeometry(W, MASK_Z - PIT_BACK_Z + 1), new THREE.MeshStandardMaterial({ color: 0x050409, roughness: 1 }));
    under.rotation.x = Math.PI / 2;
    under.position.set(0, MASK_BOTTOM, (MASK_Z + PIT_BACK_Z - 1) / 2);
    s.add(under);
    const pinLight = new THREE.Mesh(new THREE.BoxGeometry(W, 0.03, 0.05), this.neon(0xfff1dc, 0.6));
    pinLight.position.set(0, MASK_BOTTOM + 0.015, MASK_Z + 0.02);
    s.add(pinLight);
  }

  returnX(pair: number) { return (laneX(pair * 2) + laneX(pair * 2 + 1)) / 2; }

  private buildReturns() {
    const s = this.scene;
    const shell = new THREE.MeshPhysicalMaterial({ color: 0x0b0a12, roughness: 0.18, metalness: 0.3, clearcoat: 1, clearcoatRoughness: 0.05 });
    const rail = new THREE.MeshStandardMaterial({ color: 0xc4cad6, metalness: 0.95, roughness: 0.2 });
    const TRAY_Y = 0.6;
    for (let pair = 0; pair < LANES / 2; pair++) {
      const x = this.returnX(pair);
      const col = pair === 0 ? NEON.pink : NEON.blue;
      // the pedestal
      const base = new THREE.Mesh(new RoundedBox(0.42, TRAY_Y - 0.02, 1.3, 0.06), shell);
      base.position.set(x, (TRAY_Y - 0.02) / 2, RETURN_Z + 0.25);
      base.castShadow = true;
      s.add(base);
      // the hood the balls come out of
      const hood = new THREE.Mesh(new THREE.SphereGeometry(0.3, 40, 24, 0, Math.PI * 2, 0, Math.PI / 2), shell);
      hood.scale.set(0.85, 0.95, 1.15);
      hood.position.set(x, TRAY_Y - 0.02, RETURN_Z - 0.32);
      hood.castShadow = true;
      s.add(hood);
      const mouth = new THREE.Mesh(new THREE.CircleGeometry(0.15, 32), new THREE.MeshBasicMaterial({ color: 0x000000 }));
      mouth.position.set(x, TRAY_Y + BALL_R, RETURN_Z - 0.32 + 0.33);
      s.add(mouth);
      // the two rails the balls sit on
      for (const sgn of [-1, 1]) {
        const r = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 1.15, 10), rail);
        r.rotation.x = Math.PI / 2;
        r.position.set(x + sgn * 0.075, TRAY_Y + 0.012, RETURN_Z + 0.35);
        s.add(r);
      }
      // a couple of spare house balls at the front of the tray, lighter and heavier
      for (let k = 0; k < 2; k++) {
        // never the same colour as the lane balls beside them (lanes 1-2: pink, green; 3-4: blue, violet)
        const acc = pair === 0 ? [0x2f6bff, 0xffb347][k] : [0xffb347, NEON.green][k];
        const m = new THREE.MeshPhysicalMaterial({ map: ballTexture(acc, 50 + pair * 3 + k), roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.03, emissive: acc, emissiveIntensity: 0 });
        const b = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 40, 28), m);
        b.position.set(x, TRAY_Y + 0.03 + BALL_R - 0.01, RETURN_Z + 0.58 + k * 0.24);
        b.rotation.set(k * 2, k * 1.3, 0);
        b.castShadow = true;
        s.add(b);
        this.spares.push({ mesh: b, kg: k === 0 ? 5.4 : 7.3, pair, slot: b.position.clone(), hoverK: 0 });
      }
    }
  }

  private buildLights() {
    const s = this.scene;
    s.add(new THREE.HemisphereLight(0x6a5ab8, 0x0a0612, 0.2));
    // a soft warm wash from the fairy lights over the lanes (its glints run down the wax)
    for (let k = 0; k < 3; k++) {
      const z = 0.5 - k * 6.2;
      const l = new THREE.RectAreaLight(0xffd7a8, 1.6, HALL_HALF * 2 - 1, 4.5);
      l.position.set(0, CEIL - 0.3, z);
      l.lookAt(0, 0, z);
      s.add(l);
    }
    // soft white over the approaches, so the balls and returns read
    const app = new THREE.RectAreaLight(0xe8e2ff, 1.1, HALL_HALF * 2 - 1, 2.5);
    app.position.set(0, CEIL - 0.1, 2.4);
    app.lookAt(0, 0, 2.4);
    s.add(app);
    // the pin lights inside each masking unit
    for (let i = 0; i < LANES; i++) {
      const x0 = laneX(i);
      const sp = new THREE.SpotLight(0xfff3e0, 5, 5, 0.75, 0.6, 1.6);
      sp.position.set(x0, MASK_BOTTOM - 0.05, MASK_Z - 0.05);
      sp.target.position.set(x0, 0, HEAD_PIN_Z - 0.55);
      sp.shadow.mapSize.setScalar(1024);
      sp.shadow.bias = -0.0004;
      sp.shadow.normalBias = 0.01;
      sp.shadow.camera.near = 0.2;
      sp.shadow.camera.far = 4;
      s.add(sp, sp.target);
      this.deckSpots.push(sp);
    }
  }

  // ---------------------------------------------------------------- lanes' moving parts

  createLanes(onCreate?: (l: Lane) => void) {
    const { geo, map } = pinGeometry();
    const sh: LaneShared = {
      pinGeo: geo,
      pinMat: new THREE.MeshPhysicalMaterial({ map, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 0.8 }),
      ballGeo: new THREE.SphereGeometry(BALL_R, 48, 32),
      blob: blobTexture(),
      barMat: new THREE.MeshStandardMaterial({ color: 0x24242c, metalness: 0.7, roughness: 0.4 }),
      tableMat: new THREE.MeshStandardMaterial({ color: 0x15151c, metalness: 0.5, roughness: 0.5 }),
    };
    for (let i = 0; i < LANES; i++) {
      const pair = Math.floor(i / 2), left = i % 2 === 0;
      const x = this.returnX(pair);
      const rack = new THREE.Vector3(x, 0.6 + 0.03 + BALL_R - 0.01, RETURN_Z + (left ? 0.07 : 0.33));
      const hood = new THREE.Vector3(x, 0.6 + BALL_R, RETURN_Z - 0.3);
      const mat = new THREE.MeshPhysicalMaterial({ map: ballTexture(ACCENTS[i], 11 + i), roughness: 0.1, metalness: 0.05, clearcoat: 1, clearcoatRoughness: 0.03 });
      const lane = new Lane(i, laneX(i), ACCENTS[i], this.phys, sh, mat, rack, hood);
      this.scene.add(lane.group);
      this.lanes.push(lane);
      onCreate?.(lane);
    }
    void PIN_H;
  }

  /** whose lane the camera stands on */
  setMine(i: number, snap = false) {
    this.mine = i;
    this.deckSpots.forEach((s, k) => { s.castShadow = k === i; });
    if (snap) {
      this.camMode = 'approach';
      this.camTarget(this.camPos, this.camLook);
      this.camVel.set(0, 0, 0);
      this.lookVel.set(0, 0, 0);
    }
  }

  get myLane() { return this.lanes[this.mine]; }

  bump(a: number) { this.shake = Math.min(1, this.shake + a); }

  /** where the camera wants to be, and look, for the current mode */
  private camTarget(pos: THREE.Vector3, look: THREE.Vector3) {
    const x0 = laneX(this.mine);
    const lane = this.lanes[this.mine];
    if (this.camMode === 'follow' && lane) {
      const b = lane.ballPos;
      const bz = Math.min(b.z, 0.5);
      const k = THREE.MathUtils.clamp(-bz / 8, 0, 1);
      const bx = THREE.MathUtils.clamp(b.x, x0 - LANE_W, x0 + LANE_W);
      pos.set(x0 + (bx - x0) * 0.45, THREE.MathUtils.lerp(0.95, 0.62, k), Math.max(bz + 2.3, PINS_CAM_Z));
      look.set(x0 + (bx - x0) * 0.6, 0.14, Math.min(bz - 4.5, HEAD_PIN_Z - 0.35));
    } else if (this.camMode === 'pins') {
      pos.set(x0, 0.72, PINS_CAM_Z);
      look.set(x0, 0.42, HEAD_PIN_Z - 0.35);
    } else {
      pos.set(x0, CAMERA.y, CAMERA.z);
      look.set(x0, CAMERA.lookY, CAMERA.lookZ);
    }
  }

  // ---------------------------------------------------------------- frame

  resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.bloom.setSize(Math.floor(w / 2), Math.floor(h / 2));
    const dpr = this.renderer.getPixelRatio();
    this.reflector.getRenderTarget().setSize(Math.round(w * dpr * 0.5), Math.round(h * dpr * 0.5));
    this.camera.aspect = w / h;
    this.camera.fov = w / h < 1 ? 50 + (1 - w / h) * 36 : 50;
    this.camera.updateProjectionMatrix();
  }

  /**
   * Compile every shader before play. The browser only compiles a material
   * the first time it's actually drawn, which can stall a frame for most of a
   * second (on Macs especially): otherwise that happened mid-game, the first
   * time a hidden ball, the pit or the pinsetter came into view. So once, at
   * load (behind the menu), everything is shown and drawn from the approach,
   * down the lane and at the pins, then put back as it was.
   */
  warmUp() {
    const hidden: THREE.Object3D[] = [];
    this.scene.traverse((o) => { if (!o.visible) { hidden.push(o); o.visible = true; } });
    const c = this.camera;
    const was = c.position.clone(), q = c.quaternion.clone();
    this.renderer.compile(this.scene, c);
    const x0 = laneX(this.mine);
    for (const [y, z, lz] of [[CAMERA.y, CAMERA.z, CAMERA.lookZ], [0.8, -9, -17], [0.72, PINS_CAM_Z, HEAD_PIN_Z - 1]]) {
      c.position.set(x0, y, z);
      c.lookAt(x0, 0.2, lz);
      this.composer.render(0.016);
    }
    for (const o of hidden) o.visible = false;
    c.position.copy(was); c.quaternion.copy(q);
  }

  render(dt: number, t: number) {
    this.camTarget(_pos, _look);
    const smooth = this.camMode === 'follow' ? 0.32 : this.camMode === 'pins' ? 0.45 : 0.6;
    smoothDamp(this.camPos, _pos, this.camVel, smooth, Math.min(dt, 0.05));
    smoothDamp(this.camLook, _look, this.lookVel, smooth * 0.8, Math.min(dt, 0.05));
    const c = this.camera, s = this.shake;
    c.position.copy(this.camPos);
    c.position.x += Math.sin(t * 61) * s * 0.01;
    c.position.y += Math.sin(t * 53) * s * 0.01;
    if (c.aspect < 1 && this.camMode === 'approach') { c.position.z += 0.5; c.position.y += 0.15; }
    c.lookAt(this.camLook);
    this.shake *= Math.exp(-dt * 8);
    // the wall neon breathes, slowly
    for (const l of this.leds) l.update(dt, t);
    for (const n of this.neonMats) n.m.emissiveIntensity = n.base * (0.85 + 0.15 * Math.sin(t * 1.3 + n.phase));
    this.composer.render(dt);
  }
}

const _pos = new THREE.Vector3();
const _col = new THREE.Color();
const _look = new THREE.Vector3();

/** a box with rounded edges (for the ball return) */
class RoundedBox extends THREE.BufferGeometry {
  constructor(w: number, h: number, d: number, r: number) {
    super();
    const shape = new THREE.Shape();
    const x = -w / 2, y = -d / 2;
    shape.moveTo(x + r, y);
    shape.lineTo(x + w - r, y); shape.quadraticCurveTo(x + w, y, x + w, y + r);
    shape.lineTo(x + w, y + d - r); shape.quadraticCurveTo(x + w, y + d, x + w - r, y + d);
    shape.lineTo(x + r, y + d); shape.quadraticCurveTo(x, y + d, x, y + d - r);
    shape.lineTo(x, y + r); shape.quadraticCurveTo(x, y, x + r, y);
    const g = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: true, bevelSize: r * 0.5, bevelThickness: r * 0.5, bevelSegments: 3, steps: 1 });
    g.rotateX(-Math.PI / 2);
    g.translate(0, -h / 2, 0);
    this.copy(g);
  }
}
