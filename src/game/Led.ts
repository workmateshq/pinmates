/**
 * The dot-matrix LED screen over each lane: a grid of round LEDs drawn from a
 * classic 5x7 pixel font, commentating on the game (STRIKE!, SPARE, GUTTER
 * BALL...), and showing the bowler and their score in between.
 *
 * Text is laid out on a small grid of on/off cells, then every cell is drawn
 * as a dot onto a canvas texture, lit or dim, so it reads as real LEDs.
 */
import * as THREE from 'three';

const COLS = 96;
const ROWS = 30;
const PITCH = 6;

/** 5x7 font, column-encoded (bit 0 = top row) */
const FONT: Record<string, number[]> = {
  ' ': [0, 0, 0, 0, 0], '!': [0, 0, 0x5f, 0, 0], '-': [8, 8, 8, 8, 8], '.': [0, 0x60, 0x60, 0, 0],
  '/': [0x20, 0x10, 8, 4, 2], ':': [0, 0x36, 0x36, 0, 0], '?': [2, 1, 0x51, 9, 6], "'": [0, 5, 3, 0, 0],
  '*': [0, 8, 0x1c, 8, 0], '#': [0x14, 0x7f, 0x14, 0x7f, 0x14], '+': [8, 8, 0x3e, 8, 8],
  '0': [0x3e, 0x51, 0x49, 0x45, 0x3e], '1': [0, 0x42, 0x7f, 0x40, 0], '2': [0x42, 0x61, 0x51, 0x49, 0x46],
  '3': [0x21, 0x41, 0x45, 0x4b, 0x31], '4': [0x18, 0x14, 0x12, 0x7f, 0x10], '5': [0x27, 0x45, 0x45, 0x45, 0x39],
  '6': [0x3c, 0x4a, 0x49, 0x49, 0x30], '7': [1, 0x71, 9, 5, 3], '8': [0x36, 0x49, 0x49, 0x49, 0x36],
  '9': [6, 0x49, 0x49, 0x29, 0x1e],
  A: [0x7e, 0x11, 0x11, 0x11, 0x7e], B: [0x7f, 0x49, 0x49, 0x49, 0x36], C: [0x3e, 0x41, 0x41, 0x41, 0x22],
  D: [0x7f, 0x41, 0x41, 0x22, 0x1c], E: [0x7f, 0x49, 0x49, 0x49, 0x41], F: [0x7f, 9, 9, 1, 1],
  G: [0x3e, 0x41, 0x41, 0x51, 0x32], H: [0x7f, 8, 8, 8, 0x7f], I: [0, 0x41, 0x7f, 0x41, 0],
  J: [0x20, 0x40, 0x41, 0x3f, 1], K: [0x7f, 8, 0x14, 0x22, 0x41], L: [0x7f, 0x40, 0x40, 0x40, 0x40],
  M: [0x7f, 2, 4, 2, 0x7f], N: [0x7f, 4, 8, 0x10, 0x7f], O: [0x3e, 0x41, 0x41, 0x41, 0x3e],
  P: [0x7f, 9, 9, 9, 6], Q: [0x3e, 0x41, 0x51, 0x21, 0x5e], R: [0x7f, 9, 0x19, 0x29, 0x46],
  S: [0x46, 0x49, 0x49, 0x49, 0x31], T: [1, 1, 0x7f, 1, 1], U: [0x3f, 0x40, 0x40, 0x40, 0x3f],
  V: [0x1f, 0x20, 0x40, 0x20, 0x1f], W: [0x7f, 0x20, 0x18, 0x20, 0x7f], X: [0x63, 0x14, 8, 0x14, 0x63],
  Y: [3, 4, 0x78, 4, 3], Z: [0x61, 0x51, 0x49, 0x45, 0x43],
};

export type LedStyle = 'amber' | 'green' | 'pink' | 'blue' | 'red' | 'rainbow';
const COLORS: Record<Exclude<LedStyle, 'rainbow'>, string> = {
  amber: '#ffb02e', green: '#39ff88', pink: '#ff3fa4', blue: '#3fb6ff', red: '#ff3a3a',
};

interface Msg { text: string; style: LedStyle; secs: number; t: number; sparkle: boolean }

function textWidth(s: string, scale: number) { return s.length * 6 * scale - scale; }

export class LedScreen {
  readonly mesh: THREE.Group;
  private cells = new Uint8Array(COLS * ROWS);
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private tex: THREE.CanvasTexture;
  private queue: Msg[] = [];
  private idle: [string, string] = ['', ''];
  private idleStyle: LedStyle = 'amber';
  private acc = 0;
  private key = '';

  constructor(width: number, height: number) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = COLS * PITCH;
    this.canvas.height = ROWS * PITCH;
    this.ctx = this.canvas.getContext('2d')!;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 8;
    this.mesh = new THREE.Group();
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(width + 0.06, height + 0.06, 0.08),
      new THREE.MeshStandardMaterial({ color: 0x0b0b10, roughness: 0.5, metalness: 0.4 }));
    bezel.position.z = -0.045;
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(width, height),
      new THREE.MeshBasicMaterial({ map: this.tex, toneMapped: false }));
    this.mesh.add(bezel, screen);
  }

  /** what it shows when there's nothing to say: two small lines */
  setIdle(top: string, bottom: string, style: LedStyle = 'amber') {
    this.idle = [top.toUpperCase(), bottom.toUpperCase()];
    this.idleStyle = style;
  }

  /** say something big for a few seconds (long text scrolls) */
  say(text: string, style: LedStyle = 'amber', secs = 2.6, sparkle = false) {
    this.queue.push({ text: text.toUpperCase(), style, secs, t: 0, sparkle });
    if (this.queue.length > 3) this.queue.splice(1, this.queue.length - 3);
  }

  clear() { this.queue = []; }

  update(dt: number, t: number) {
    const m = this.queue[0];
    if (m) {
      m.t += dt;
      if (m.t >= m.secs) this.queue.shift();
    }
    // redraw at ~20 fps when animating, otherwise only on change
    this.acc += dt;
    const cur = this.queue[0];
    const animating = !!cur && (cur.style === 'rainbow' || cur.sparkle || textWidth(cur.text, 2) > COLS);
    const key = cur ? `${cur.text}|${cur.style}` : `${this.idle.join('|')}|${this.idleStyle}`;
    if (!animating && key === this.key) return;
    if (animating && this.acc < 0.05 && key === this.key) return;
    this.acc = 0;
    this.key = key;
    this.cells.fill(0);
    if (cur) {
      const w = textWidth(cur.text, 2);
      let x = Math.floor((COLS - w) / 2);
      if (w > COLS) x = Math.round(COLS - (cur.t / cur.secs) * (w + COLS));
      this.print(cur.text, x, 8, 2);
      this.paint(cur.style, t, cur.sparkle, cur.t);
    } else {
      for (const [k, line] of this.idle.entries()) {
        const s = line.slice(0, 16);
        this.print(s, Math.floor((COLS - textWidth(s, 1)) / 2), k === 0 ? 5 : 18, 1);
      }
      this.paint(this.idleStyle, t, false, 0);
    }
  }

  private print(s: string, x0: number, y0: number, scale: number) {
    let x = x0;
    for (const ch of s) {
      const g = FONT[ch] ?? FONT['?'];
      for (let c = 0; c < 5; c++) {
        for (let r = 0; r < 7; r++) {
          if (!(g[c] & (1 << r))) continue;
          for (let sx = 0; sx < scale; sx++) for (let sy = 0; sy < scale; sy++) {
            const cx = x + c * scale + sx, cy = y0 + r * scale + sy;
            if (cx >= 0 && cx < COLS && cy >= 0 && cy < ROWS) this.cells[cy * COLS + cx] = 1;
          }
        }
      }
      x += 6 * scale;
    }
  }

  private paint(style: LedStyle, t: number, sparkle: boolean, age: number) {
    const g = this.ctx;
    g.fillStyle = '#050407';
    g.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const r = PITCH * 0.36;
    // a blink at the start of a big message
    const blinkOff = style !== 'amber' && age < 0.6 && Math.floor(age * 8) % 2 === 1;
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        let on = this.cells[y * COLS + x] === 1 && !blinkOff;
        if (!on && sparkle && Math.random() < 0.012) on = true;
        if (on) {
          g.fillStyle = style === 'rainbow' ? `hsl(${(x * 4 - t * 240) % 360}, 100%, 62%)` : COLORS[style];
        } else {
          g.fillStyle = '#1a1216';
        }
        g.beginPath();
        g.arc(x * PITCH + PITCH / 2, y * PITCH + PITCH / 2, r, 0, Math.PI * 2);
        g.fill();
      }
    }
    this.tex.needsUpdate = true;
  }
}
