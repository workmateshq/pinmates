/**
 * A ten-pin score sheet: the rolls, and everything the rules make of them.
 *
 * - Frames 1-9: a strike ends the frame (10 + the next two balls); otherwise
 *   two balls, and a spare (all ten in two) scores 10 + the next ball.
 * - Frame 10: a strike or a spare earns the bonus balls in the frame itself,
 *   up to three balls, with a fresh rack after each strike or spare.
 * - 12 strikes is 300.
 */
import { FRAMES } from './consts';

export type Rack = 'full' | 'keep' | 'done';

export interface FrameView {
  /** the marks in the frame's small boxes: 'X', '/', '-', or a digit */
  marks: string[];
  /** running total, once this frame can be scored */
  total: number | null;
}

export class Sheet {
  rolls: number[] = [];

  reset() { this.rolls = []; }

  /** which frame (0-9) and ball (0-2) is next; frame 10 when the game is over */
  get position(): { frame: number; ball: number } {
    let i = 0;
    for (let f = 0; f < FRAMES - 1; f++) {
      if (i >= this.rolls.length) return { frame: f, ball: 0 };
      if (this.rolls[i] === 10) { i++; continue; }
      if (i + 1 >= this.rolls.length) return { frame: f, ball: 1 };
      i += 2;
    }
    const tenth = this.rolls.slice(i);
    if (this.tenthDone(tenth)) return { frame: FRAMES, ball: 0 };
    return { frame: FRAMES - 1, ball: tenth.length };
  }

  get done() { return this.position.frame >= FRAMES; }

  private tenthDone(t: number[]) {
    if (t.length < 2) return false;
    if (t.length === 2) return t[0] + t[1] < 10;
    return true;
  }

  /**
   * Record a ball. Says what the pinsetter does next: a full rack, keep the
   * pins still standing, or nothing more (the game is over).
   */
  add(pins: number): Rack {
    const { frame, ball } = this.position;
    this.rolls.push(pins);
    if (this.done) return 'done';
    if (frame < FRAMES - 1) return pins === 10 || ball === 1 ? 'full' : 'keep';
    // frame 10
    const t = this.rolls.slice(this.rolls.length - ball - 1);
    if (ball === 0) return t[0] === 10 ? 'full' : 'keep';
    // ball 2 of the 10th (a third is coming)
    if (t[0] === 10) return t[1] === 10 ? 'full' : 'keep';
    return 'full'; // a spare
  }

  /** each frame's marks and running total */
  frames(): FrameView[] {
    const r = this.rolls;
    const out: FrameView[] = [];
    let i = 0, sum = 0;
    for (let f = 0; f < FRAMES; f++) {
      const marks: string[] = [];
      let total: number | null = null;
      if (f < FRAMES - 1) {
        if (i < r.length && r[i] === 10) {
          marks.push('', 'X');
          if (i + 2 < r.length) { sum += 10 + r[i + 1] + r[i + 2]; total = sum; }
          i += 1;
        } else {
          if (i < r.length) marks.push(digit(r[i]));
          if (i + 1 < r.length) {
            const spare = r[i] + r[i + 1] === 10;
            marks.push(spare ? '/' : digit(r[i + 1]));
            if (spare) { if (i + 2 < r.length) { sum += 10 + r[i + 2]; total = sum; } }
            else { sum += r[i] + r[i + 1]; total = sum; }
          }
          i += 2;
        }
      } else {
        const t = r.slice(i, i + 3);
        // marks: a strike or spare in the 10th can follow another
        let standing = 10;
        t.forEach((n, k) => {
          if (n === 10 && standing === 10) { marks.push('X'); standing = 10; return; }
          if (k > 0 && standing < 10 && n === standing) { marks.push('/'); standing = 10; return; }
          marks.push(digit(n));
          standing = standing - n;
          if (standing <= 0) standing = 10;
        });
        if (this.tenthDone(t)) { sum += t.reduce((a, b) => a + b, 0); total = sum; }
      }
      out.push({ marks, total });
    }
    return out;
  }

  /** the score so far, counting only frames that can be scored */
  get total() {
    let t = 0;
    for (const f of this.frames()) if (f.total != null) t = f.total;
    return t;
  }

  /** the score as it stands, counting unfinished bonuses at face value (for the live board) */
  get running() {
    const fs = this.frames();
    let t = 0;
    for (const f of fs) if (f.total != null) t = f.total;
    // add the pins of frames that are waiting on a bonus or still in play
    const scored = fs.filter((f) => f.total != null).length;
    if (scored >= FRAMES) return t;
    let i = 0;
    for (let f = 0; f < scored && f < FRAMES - 1; f++) i += this.rolls[i] === 10 ? 1 : 2;
    for (let k = i; k < this.rolls.length; k++) t += this.rolls[k];
    return t;
  }
}

function digit(n: number) { return n === 0 ? '-' : String(n); }
