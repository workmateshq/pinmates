/**
 * Confetti cannons: two bursts from the bottom corners of the screen,
 * firing up and in, falling with a flutter. A canvas over everything that
 * removes itself when the last piece has fallen.
 */
const COLORS = ['#ffd36b', '#ffb02e', '#ff3fa4', '#3fb6ff', '#39ff88', '#ffffff', '#b46bff'];

interface Bit { x: number; y: number; vx: number; vy: number; r: number; vr: number; w: number; h: number; c: string; flip: number; vf: number }

export function confettiCannons(count = 170) {
  const cv = document.createElement('canvas');
  cv.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:50';
  document.body.appendChild(cv);
  const dpr = Math.min(2, devicePixelRatio || 1);
  const W = innerWidth, H = innerHeight;
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d')!;
  g.scale(dpr, dpr);
  const bits: Bit[] = [];
  const fire = (fromLeft: boolean) => {
    for (let i = 0; i < count / 2; i++) {
      // up and in, about 55-80 degrees, at a spread of speeds
      const a = (55 + Math.random() * 25) * Math.PI / 180;
      const sp = (0.9 + Math.random() * 0.75) * Math.min(H, 900) * 1.55;
      bits.push({
        x: fromLeft ? -10 : W + 10, y: H + 10,
        vx: Math.cos(a) * sp * (fromLeft ? 1 : -1), vy: -Math.sin(a) * sp,
        r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 14,
        w: 6 + Math.random() * 6, h: 3 + Math.random() * 4,
        c: COLORS[(Math.random() * COLORS.length) | 0], flip: Math.random() * Math.PI, vf: 6 + Math.random() * 10,
      });
    }
  };
  fire(true); fire(false);
  let last = performance.now();
  const tick = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    g.clearRect(0, 0, W, H);
    let alive = 0;
    for (const b of bits) {
      b.vy += 1100 * dt;                       // gravity
      const drag = Math.exp(-(b.vy > 0 ? 3.2 : 1.1) * dt);   // paper flutters down slowly
      b.vx *= drag; b.vy *= drag;
      b.x += b.vx * dt; b.y += b.vy * dt + Math.sin(b.flip) * 0.6;
      b.r += b.vr * dt; b.flip += b.vf * dt;
      if (b.y > H + 30) continue;
      alive++;
      g.save();
      g.translate(b.x, b.y); g.rotate(b.r);
      g.scale(1, Math.cos(b.flip));             // the tumble: it turns edge-on and back
      g.fillStyle = b.c;
      g.fillRect(-b.w / 2, -b.h / 2, b.w, b.h);
      g.restore();
    }
    if (alive) requestAnimationFrame(tick); else cv.remove();
  };
  requestAnimationFrame(tick);
}
