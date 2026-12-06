import { RAPIER } from './game/Phys';
import { World } from './game/World';
import { Game } from './game/Game';
import { UI } from './ui/UI';
import { unlockAudio } from './audio/Sfx';

await RAPIER.init();
unlockAudio();
const world = new World(document.getElementById('app')!);
const game = new Game(world);
const ui = new UI(game);
world.warmUp();   // every shader compiled now, not mid-roll

let last = performance.now();
function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  game.update(dt);
  ui.update();
  world.render(dt, now / 1000);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

(window as any).__pm = { world, game };
