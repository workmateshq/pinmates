/**
 * Canvas-drawn textures: the maple lane with its arrows and dots, the
 * approach, the house balls, the pins' neck stripes, and the glow-in-the-dark
 * carpet bowling centres love.
 */
import * as THREE from 'three';
import { DECK_END_Z, FT, HEAD_PIN_Z, LANE_W, PIN_SPOTS } from './consts';

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')!] as const;
}

function tex(c: HTMLCanvasElement, srgb = true) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 16;
  t.needsUpdate = true;
  return t;
}

/** a small seeded random, so every lane gets the same boards each load */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

const BOARDS = 39;

/** maple boards along a strip `lenM` metres long, drawn at `ppm` px per metre */
function boards(ctx: CanvasRenderingContext2D, w: number, h: number, seed: number) {
  const r = rng(seed);
  const bw = w / BOARDS;
  for (let b = 0; b < BOARDS; b++) {
    const tone = r();
    const L = 56 + tone * 9, S = 48 + r() * 10;
    ctx.fillStyle = `hsl(${32 + r() * 5}, ${S}%, ${L}%)`;
    ctx.fillRect(b * bw, 0, bw + 1, h);
    // grain: long faint streaks
    for (let g = 0; g < 7; g++) {
      ctx.strokeStyle = `rgba(${90 + r() * 40}, ${50 + r() * 20}, 20, ${0.05 + r() * 0.08})`;
      ctx.lineWidth = 0.6 + r() * 1.2;
      const x0 = b * bw + r() * bw;
      ctx.beginPath();
      ctx.moveTo(x0, 0);
      for (let y = 0; y <= h; y += h / 12) ctx.lineTo(x0 + Math.sin(y * 0.002 + g) * bw * 0.25, y);
      ctx.stroke();
    }
    // the seams between boards
    ctx.fillStyle = 'rgba(70, 38, 12, 0.35)';
    ctx.fillRect(b * bw, 0, 1, h);
  }
  // butt joints: short boards end at random points along the lane
  for (let b = 0; b < BOARDS; b++) {
    for (let k = 0; k < 3; k++) {
      const y = r() * h;
      ctx.fillStyle = 'rgba(70, 38, 12, 0.3)';
      ctx.fillRect(b * bw, y, bw, 1.2);
    }
  }
}

/** the lane: foul line (bottom of the canvas) to the end of the pin deck (top) */
export function laneTexture(): THREE.CanvasTexture {
  const W = 512, H = 4096;
  const [c, ctx] = canvas(W, H);
  boards(ctx, W, H, 7);
  const len = -DECK_END_Z;
  const yOf = (z: number) => H * (z - DECK_END_Z) / (0 - DECK_END_Z);
  const xOf = (board: number) => W - (board - 0.5) * (W / BOARDS); // board 1 on the right
  const pxPerM = H / len;
  // foul line
  ctx.fillStyle = '#121016';
  ctx.fillRect(0, yOf(0) - 0.012 * pxPerM, W, 0.012 * pxPerM + 2);
  // the dots at 7 ft
  ctx.fillStyle = '#1b1320';
  for (const b of [3, 5, 8, 11, 14, 26, 29, 32, 35, 37]) {
    ctx.beginPath();
    ctx.ellipse(xOf(b), yOf(-7 * FT), 4, 4 * 0.6, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // the arrows: a V of seven, the middle one furthest down
  for (const b of [5, 10, 15, 20, 25, 30, 35]) {
    const ft = 16 - (Math.abs(b - 20) / 15) * 3.5;
    const y = yOf(-ft * FT);
    const x = xOf(b);
    const hgt = 0.33 * pxPerM, wd = (W / BOARDS) * 0.95;
    ctx.fillStyle = '#17101c';
    ctx.beginPath();
    ctx.moveTo(x, y - hgt);
    ctx.lineTo(x + wd / 2, y);
    ctx.lineTo(x - wd / 2, y);
    ctx.closePath();
    ctx.fill();
  }
  // the pin deck: a slightly paler, harder surface, with the ten spots
  const deckStart = yOf(HEAD_PIN_Z + 0.55);
  ctx.fillStyle = 'rgba(255, 240, 220, 0.08)';
  ctx.fillRect(0, 0, W, deckStart);
  ctx.fillStyle = 'rgba(40, 20, 30, 0.6)';
  for (const [x, z] of PIN_SPOTS) {
    ctx.beginPath();
    ctx.ellipse(W / 2 + (x / LANE_W) * W, yOf(z), 0.026 * (W / LANE_W), 0.026 * pxPerM, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // the guide arrows / dots near the deck (range finders at 34-40 ft)
  ctx.fillStyle = '#1b1320';
  for (const b of [10, 30]) {
    ctx.fillRect(xOf(b) - 2, yOf(-40 * FT), 4, 0.9 * pxPerM);
  }
  return tex(c);
}

/** the approach: boards and the two rows of dots */
export function approachTexture(widthM: number, lenM: number, lane: number, color: string): THREE.CanvasTexture {
  const W = 512, H = Math.round(512 * lenM / widthM);
  const [c, ctx] = canvas(W, H);
  boards(ctx, W, H, 21);
  // a little darker and more worn than the lane
  ctx.fillStyle = 'rgba(30, 14, 4, 0.18)';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#1b1320';
  const bw = W / BOARDS;
  for (const zFt of [2, 12, 15]) {
    const y = (zFt * FT / lenM) * H;
    for (const b of [3, 5, 8, 11, 14, 20, 26, 29, 32, 35, 37]) {
      ctx.beginPath();
      ctx.arc(W - (b - 0.5) * bw, y, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  void lane; void color;
  return tex(c);
}

/**
 * A house ball: a pearly swirl in the lane's neon colour, with the three
 * finger holes. Equirectangular, so it wraps a sphere.
 */
const maps = new Map<HTMLCanvasElement, { roughness: THREE.CanvasTexture; clearcoat: THREE.CanvasTexture }>();

/** a house ball's material: glossy, pearly shell, the finger holes matte */
export function ballMaterial(accent: number, seed: number, extra: THREE.MeshPhysicalMaterialParameters = {}) {
  const map = ballTexture(accent, seed);
  const m = maps.get(map.image as HTMLCanvasElement)!;
  return new THREE.MeshPhysicalMaterial({
    map, roughness: 1, roughnessMap: m.roughness, clearcoat: 1, clearcoatMap: m.clearcoat, clearcoatRoughness: 0.03, ...extra,
  });
}

export function ballTexture(accent: number, seed: number): THREE.CanvasTexture {
  const W = 512, H = 256;
  const [c, ctx] = canvas(W, H);
  const col = new THREE.Color(accent);
  const dark = col.clone().multiplyScalar(0.18);
  const img = ctx.createImageData(W, H);
  const r = rng(seed);
  const p = [r() * 6, r() * 6, r() * 6, r() * 6];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = (x / W) * Math.PI * 2, v = (y / H) * Math.PI;
      // swirl: nested sines, wrapping seamlessly in u
      const s = Math.sin(3 * u + 4 * Math.sin(2 * v + p[0]) + 2 * Math.cos(u + p[1]))
        + 0.6 * Math.sin(5 * v + 3 * Math.sin(2 * u + p[2]) + p[3]);
      const k = THREE.MathUtils.smoothstep(s, -0.4, 1.2);
      const i = (y * W + x) * 4;
      const cc = dark.clone().lerp(col, k * 0.9).lerp(new THREE.Color(1, 1, 1), Math.max(0, k - 0.85) * 1.6);
      img.data[i] = cc.r * 255; img.data[i + 1] = cc.g * 255; img.data[i + 2] = cc.b * 255; img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  // finger holes: two fingers side by side, the thumb below them. Drawn as
  // true circles on the sphere (an equirectangular map stretches across by
  // 1/cos(latitude)), each a matte black well with a soft dark rim.
  const holes = [[W * 0.226, H * 0.4, 7.5], [W * 0.274, H * 0.4, 7.5], [W * 0.25, H * 0.57, 9]] as const;
  const shape = (g: CanvasRenderingContext2D, hx: number, hy: number, hr: number, grow = 0) => {
    const lat = (0.5 - hy / H) * Math.PI;
    g.beginPath(); g.ellipse(hx, hy, (hr + grow) / Math.cos(lat), hr + grow, 0, 0, Math.PI * 2);
  };
  for (const [hx, hy, hr] of holes) {
    shape(ctx, hx, hy, hr, 1.6); ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fill();        // the edge rolling into the hole
    const lat = (0.5 - hy / H) * Math.PI;
    const grd = ctx.createRadialGradient(hx, hy, 0, hx, hy, hr);
    grd.addColorStop(0, '#000000'); grd.addColorStop(0.7, '#030204'); grd.addColorStop(1, '#0d0a10');
    ctx.save(); ctx.translate(hx, hy); ctx.scale(1 / Math.cos(lat), 1); ctx.translate(-hx, -hy);
    ctx.beginPath(); ctx.arc(hx, hy, hr, 0, Math.PI * 2); ctx.fillStyle = grd; ctx.fill();
    ctx.restore();
  }
  // where the holes are, for the material: rough (matte) and no clear coat there
  const [rc, rctx] = canvas(W, H);
  rctx.fillStyle = 'rgb(26,26,26)'; rctx.fillRect(0, 0, W, H);           // the shell: roughness ~0.1
  const [cc, cctx] = canvas(W, H);
  cctx.fillStyle = '#ffffff'; cctx.fillRect(0, 0, W, H);                  // the shell: full clear coat
  for (const [hx, hy, hr] of holes) {
    shape(rctx, hx, hy, hr, 1); rctx.fillStyle = '#ffffff'; rctx.fill();
    shape(cctx, hx, hy, hr, 1); cctx.fillStyle = '#000000'; cctx.fill();
  }
  maps.set(c, { roughness: tex(rc, false), clearcoat: tex(cc, false) });
  return tex(c);
}

/**
 * The pin's stripes, for a lathe whose texture v runs up the pin: `heightAt(v)`
 * is the height (m) at that v. Two red bands round the neck.
 */
export function pinTexture(heightAt: (v: number) => number): THREE.CanvasTexture {
  const W = 4, H = 512;
  const [c, ctx] = canvas(W, H);
  for (let row = 0; row < H; row++) {
    const v = 1 - row / (H - 1);
    const y = heightAt(v) / 0.0254; // inches
    const red = (y > 9.05 && y < 9.55) || (y > 10.2 && y < 10.7);
    ctx.fillStyle = red ? '#e0103a' : '#f6f4f1';
    ctx.fillRect(0, row, W, 1);
  }
  return tex(c);
}

/** the hall carpet: dark, with neon squiggles that glow under the black lights */
export function carpetTexture(): { map: THREE.CanvasTexture; glow: THREE.CanvasTexture } {
  const S = 512;
  const [c, ctx] = canvas(S, S);
  const [g, gx] = canvas(S, S);
  ctx.fillStyle = '#0a0812';
  ctx.fillRect(0, 0, S, S);
  gx.fillStyle = '#000';
  gx.fillRect(0, 0, S, S);
  const r = rng(99);
  const cols = ['#ff3fa4', '#39ff88', '#3fb6ff', '#b46bff'];
  for (let i = 0; i < 46; i++) {
    const col = cols[i % cols.length];
    const x = r() * S, y = r() * S, k = r();
    for (const [cx, alpha] of [[ctx, 0.85], [gx, 1]] as const) {
      cx.save();
      cx.translate(x, y);
      cx.rotate(r() * Math.PI * 2);
      cx.globalAlpha = alpha;
      cx.strokeStyle = col; cx.fillStyle = col; cx.lineWidth = 3;
      if (k < 0.35) { // squiggle
        cx.beginPath();
        for (let t = 0; t <= 1; t += 0.05) cx.lineTo(t * 60 - 30, Math.sin(t * 12) * 6);
        cx.stroke();
      } else if (k < 0.6) { // ring
        cx.beginPath(); cx.arc(0, 0, 6 + r() * 6, 0, Math.PI * 2); cx.stroke();
      } else if (k < 0.8) { // triangle
        cx.beginPath(); cx.moveTo(0, -9); cx.lineTo(8, 6); cx.lineTo(-8, 6); cx.closePath(); cx.stroke();
      } else { // dots
        for (let d = 0; d < 3; d++) { cx.beginPath(); cx.arc(d * 9 - 9, 0, 2.4, 0, Math.PI * 2); cx.fill(); }
      }
      cx.restore();
    }
  }
  const map = tex(c), glow = tex(g);
  for (const t of [map, glow]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  return { map, glow };
}

/** a soft round shadow, for contact shadows under balls and pins */
export function blobTexture(): THREE.CanvasTexture {
  const S = 128;
  const [c, ctx] = canvas(S, S);
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0, 'rgba(0,0,0,0.85)');
  g.addColorStop(0.45, 'rgba(0,0,0,0.45)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  return tex(c, false);
}

/**
 * Text drawn as a neon sign: a coloured glow round a near-white core. Used on
 * the masking units over the pins.
 */
export function neonText(text: string, color: string, w = 512, h = 128, font = '900 italic 84px system-ui, sans-serif'): THREE.CanvasTexture {
  const [c, ctx] = canvas(w, h);
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = color;
  for (const blur of [28, 14]) {
    ctx.shadowBlur = blur;
    ctx.fillStyle = color;
    ctx.fillText(text, w / 2, h / 2);
  }
  ctx.shadowBlur = 4;
  ctx.fillStyle = '#ffffff';
  ctx.globalAlpha = 0.85;
  ctx.fillText(text, w / 2, h / 2);
  return tex(c);
}

/** a lane number, black, to lay on the boards (transparent around it) */
export function laneNumberTexture(n: number): THREE.CanvasTexture {
  const [c, ctx] = canvas(256, 256);
  ctx.font = '900 italic 200px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#0d0b10';
  ctx.fillText(String(n), 128, 136);
  return tex(c);
}
