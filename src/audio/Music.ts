/**
 * Game music: the tracks in src/music, rotating. Each game starts on the next
 * track; when a track finishes the next one plays, round and round, until
 * the menu. It drops back under the results. Plain <audio> elements, bundled
 * by Vite.
 */
import hype from '../music/hitslab-trap-trap-hype-beat.mp3';
import trap from '../music/playstarz_music-trap-basketball-beat-music.mp3';
import vlog from '../music/tatamusic-vlog-hip-hop-basketball-music.mp3';

const TRACKS = [hype, trap, vlog];
const LEVEL_ROUND = 0.55;
const LEVEL_RESULTS = 0.3;

let round = -1;
let el: HTMLAudioElement | null = null;
let fadeTimer = 0;
let muted = false;
/** the volume tracks play at right now (the game, or under the results) */
let level = LEVEL_ROUND;

function fadeTo(target: number, secs: number, then?: () => void) {
  clearInterval(fadeTimer);
  const a = el;
  if (!a) return;
  const from = a.volume, t0 = performance.now();
  fadeTimer = window.setInterval(() => {
    const k = Math.min(1, (performance.now() - t0) / (secs * 1000));
    a.volume = from + (target - from) * k;
    if (k >= 1) { clearInterval(fadeTimer); then?.(); }
  }, 30);
}

/** the next track in the rotation, from the top; when it ends, the one after */
function play() {
  clearInterval(fadeTimer);
  el?.pause();
  round = (round + 1) % TRACKS.length;
  const a = new Audio(TRACKS[round]);
  el = a;
  a.volume = level;
  a.muted = muted;
  a.addEventListener('ended', () => { if (el === a) play(); });
  void a.play().catch(() => { /* no gesture yet: stays silent */ });
}

export const Music = {
  /** the music toggle */
  setMuted(m: boolean) { muted = m; if (el) el.muted = m; },
  /** a game is starting: the next track, from the top */
  nextRound() {
    level = LEVEL_ROUND;
    play();
  },
  /** the round is over: sit under the results */
  results() { level = LEVEL_RESULTS; fadeTo(LEVEL_RESULTS, 1.2); },
  /** back to the menu: fade out and stop */
  stop() {
    const a = el;
    if (!a) return;
    el = null;   // so its 'ended' doesn't start the next one
    const fade = () => { a.volume = Math.max(0, a.volume - 0.05); if (a.volume > 0) setTimeout(fade, 30); else a.pause(); };
    clearInterval(fadeTimer);
    fade();
  },
};
