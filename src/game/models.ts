/**
 * The pin's shape, from the regulation profile (USBC): diameters at heights up
 * the pin, in inches. One smooth curve through them makes the lathe the pin is
 * drawn with, and the two convex hulls its collider is made of (belly, then
 * neck and head, since a pin's waist is concave).
 */
import * as THREE from 'three';
import { pinTexture } from './textures';

const IN = 0.0254;

/** [height, diameter] in inches, base to crown */
const PROFILE: [number, number][] = [
  [0, 2.031], [0.375, 2.43], [0.75, 2.828], [1.5, 3.4], [2.25, 3.906], [3.375, 4.510], [4.5, 4.766],
  [5.875, 4.563], [7.25, 3.703], [8.625, 2.472], [9.375, 1.965], [10.0, 1.797], [10.875, 1.870],
  [11.75, 2.099], [12.625, 2.250], [13.5, 2.108], [14.1, 1.72], [14.6, 1.12], [14.9, 0.5], [15, 0],
];

let curvePts: THREE.Vector2[] | null = null;

/** the outline as (radius, height) points in metres, base first, ~90 of them */
export function pinOutline(): THREE.Vector2[] {
  if (curvePts) return curvePts;
  const c = new THREE.CatmullRomCurve3(PROFILE.map(([h, d]) => new THREE.Vector3((d / 2) * IN, h * IN, 0)), false, 'centripetal');
  const pts = c.getSpacedPoints(88).map((p) => new THREE.Vector2(Math.max(0, p.x), p.y));
  pts[pts.length - 1].set(0, 15 * IN);
  // close the base: the centre of the bottom face first
  curvePts = [new THREE.Vector2(0, 0), ...pts];
  return curvePts;
}

export function pinGeometry(): { geo: THREE.LatheGeometry; map: THREE.Texture } {
  const pts = pinOutline();
  const geo = new THREE.LatheGeometry(pts, 40);
  // the lathe's v runs along the point list: height at each v, for the stripes
  const heights = pts.map((p) => p.y);
  const heightAt = (v: number) => {
    const f = v * (heights.length - 1), i = Math.floor(f), k = f - i;
    return heights[Math.min(i, heights.length - 1)] * (1 - k) + heights[Math.min(i + 1, heights.length - 1)] * k;
  };
  return { geo, map: pinTexture(heightAt) };
}

/** points for the collider's two convex pieces, split at the neck */
export function pinHulls(): Float32Array[] {
  const pts = pinOutline().slice(1);
  const split = 9.6 * IN;
  const ring = (lo: number, hi: number) => {
    const out: number[] = [];
    for (const p of pts) {
      if (p.y < lo - 1e-6 || p.y > hi + 1e-6) continue;
      if (p.x < 1e-4) { out.push(0, p.y, 0); continue; }
      for (let a = 0; a < 14; a++) {
        const t = (a / 14) * Math.PI * 2;
        out.push(Math.cos(t) * p.x, p.y, Math.sin(t) * p.x);
      }
    }
    return new Float32Array(out);
  };
  return [ring(0, split + 0.004), ring(split - 0.004, 15 * IN)];
}

/** a half-pipe gutter along z, as triangles: inner surface, facing up */
export function halfPipe(xc: number, r: number, z0: number, z1: number, segs = 14, rings = 12) {
  const pos: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= rings; j++) {
    const z = z0 + (z1 - z0) * (j / rings);
    for (let i = 0; i <= segs; i++) {
      const t = Math.PI + (i / segs) * Math.PI;
      pos.push(xc + Math.cos(t) * r, Math.sin(t) * r, z);
    }
  }
  const row = segs + 1;
  for (let j = 0; j < rings; j++) {
    for (let i = 0; i < segs; i++) {
      const a = j * row + i, b = a + 1, c = a + row, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
}
