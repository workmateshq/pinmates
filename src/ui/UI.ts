/**
 * Menus and HUD: title (name, solo, create, join), the room lobby, the live score
 * sheets and toasts during a game, and the results.
 */
import './ui.css';
import { ACCENTS } from '../game/consts';
import type { Game, Standing } from '../game/Game';
import { online, avatarUrl } from '../net/Online';
import { setSfxOn, Sfx } from '../audio/Sfx';
import { Music } from '../audio/Music';
import { confettiCannons } from './Confetti';

const NAME_KEY = 'pinmates-name';

type Screen = 'title' | 'lobby' | 'results' | 'none';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent?: HTMLElement, text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  parent?.appendChild(e);
  return e;
}

/** the Pinmates logo (public/logo.svg) */
function mark(parent: HTMLElement, small = false) {
  const m = el('img', 'hm-logo' + (small ? ' sm' : ''), parent) as HTMLImageElement;
  m.src = `${import.meta.env.BASE_URL}logo.svg`;
  m.alt = 'Pinmates';
  m.draggable = false;
  return m;
}

/** how long the how-to line stays up once play starts */
const TIP_SECONDS = 10;

const css = (n: number) => '#' + n.toString(16).padStart(6, '0');

/**
 * An embedding app's ?group=<id> (any length or characters) as a 4-letter room
 * code. Same hash and letters (no I or O) as Hoopmates / Clawmates /
 * Among Mates, so a Workmates space maps to the same code in all of them.
 */
const GROUP_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
function groupRoom(id: string | null): string | null {
  if (!id) return null;
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < id.length; i++) {
    const ch = id.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  let hash = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += GROUP_LETTERS[hash % GROUP_LETTERS.length];
    hash = Math.floor(hash / GROUP_LETTERS.length);
  }
  return code;
}

export class UI {
  private root = document.getElementById('ui')!;
  private screens: Record<Exclude<Screen, 'none'>, HTMLDivElement>;
  private screen: Screen = 'title';
  private codeInput!: HTMLInputElement;
  private nameInput!: HTMLInputElement;
  private lobbyName!: HTMLInputElement;
  private status!: HTMLDivElement;
  private titleBtns: HTMLElement[] = [];
  private linkBtn!: HTMLDivElement;
  private lobbyCode!: HTMLDivElement;
  private copyBtn!: HTMLDivElement;
  private slots!: HTMLDivElement;
  private lobbyNote!: HTMLDivElement;
  private startBtn!: HTMLDivElement;
  private resList!: HTMLDivElement;
  private resBest!: HTMLDivElement;
  private resNote!: HTMLDivElement;
  private againBtn!: HTMLDivElement;
  private exitBtn!: HTMLDivElement;
  private hud!: HTMLDivElement;
  private sheets!: HTMLDivElement;
  private toastEl!: HTMLDivElement;
  private chipKey = '';
  private standings: Standing[] = [];
  private linkRoom = '';

  constructor(private game: Game) {
    this.screens = { title: this.buildTitle(), lobby: this.buildLobby(), results: this.buildResults() };
    this.buildHud();
    this.buildSoundToggles();
    online.onChange = () => this.syncOnline();
    online.onRound = (lineup) => {
      this.game.setupOnline(lineup);
      this.game.startCountdown();
      this.show('none');
    };
    game.onEnd = (s) => {
      this.standings = s;
      this.fillResults();
      this.show('results');
      // you won (top score, ties included): confetti cannons and applause
      const me = s.find((x) => x.me);
      if (me && me.score >= s[0].score) { confettiCannons(); Sfx.applause(); }
    };
    game.onToast = (t, big) => this.toast(t, big);

    // a /pinmates/<room> link (404.html turns it into ?room=), or an embedding
    // app's ?group=<id> — how Workmates opens the arcade machine, one room per
    // space — hashed to a 4-letter code like the other Mates games
    const params = new URLSearchParams(location.search);
    const q = params.get('room') || groupRoom(params.get('group'));
    if (q) {
      this.linkRoom = q;
      this.linkBtn.textContent = `Join room ${q.toUpperCase()}`;
      this.linkBtn.style.display = '';
      void online.enter(q, this.myName());   // straight in (blank: the room picks a nickname)
    }
    this.show('title');
  }

  private show(s: Screen) {
    this.screen = s;
    for (const [k, e] of Object.entries(this.screens)) e.classList.toggle('on', k === s);
    this.hud.classList.toggle('on', s === 'none');
  }

  // ---------------------------------------------------------------- title

  /**
   * Music and sound-effects on/off, top right on every screen, like Candymates.
   * Each player's choice is remembered on their device and only affects them.
   */
  private buildSoundToggles() {
    const read = (k: string) => { try { return localStorage.getItem(`pinmates-${k}`) !== 'off'; } catch { return true; } };
    const prefs = { music: read('music'), sfx: read('sfx') };
    const box = el('div', 'hm-sound', this.root);
    const ICONS = {
      music: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V6l11-2v12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="6.5" cy="18" r="2.5" fill="currentColor"/><circle cx="17.5" cy="16" r="2.5" fill="currentColor"/><path class="off-slash" d="M3 3l18 18" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
      sfx: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/><path class="on-waves" d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path class="off-slash" d="M3 3l18 18" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    };
    const LABELS = { music: 'Music', sfx: 'Sound effects' };
    const btns = {} as Record<'music' | 'sfx', HTMLButtonElement>;
    const apply = () => {
      Music.setMuted(!prefs.music);
      setSfxOn(prefs.sfx);
      for (const k of ['music', 'sfx'] as const) {
        const on = prefs[k];
        btns[k].setAttribute('aria-pressed', String(on));
        btns[k].classList.toggle('off', !on);
        btns[k].title = `${LABELS[k]} ${on ? 'on' : 'off'} (click to turn ${on ? 'off' : 'on'})`;
      }
    };
    for (const k of ['music', 'sfx'] as const) {
      const b = el('button', 'hm-sound-btn', box) as HTMLButtonElement;
      b.type = 'button';
      b.setAttribute('aria-label', LABELS[k]);
      b.innerHTML = ICONS[k];
      // don't let the press reach the game (it would pick up a ball)
      b.addEventListener('pointerdown', (e) => e.stopPropagation());
      b.addEventListener('click', (e) => {
        prefs[k] = !prefs[k];
        try { localStorage.setItem(`pinmates-${k}`, prefs[k] ? 'on' : 'off'); } catch { /* private mode */ }
        apply();
        if (e.detail) b.blur();
      });
      btns[k] = b;
    }
    apply();
  }

  private buildTitle() {
    const s = el('div', 'hm-screen', this.root);
    const p = el('div', 'hm-panel', s);
    mark(p);
    el('div', 'hm-tag', p, 'Neon ten-pin bowling. Solo or up to 4 players.');
    this.nameInput = this.buildNameInput(p);
    this.linkBtn = el('div', 'hm-btn primary', p, 'Join room');
    this.linkBtn.style.display = 'none';
    this.linkBtn.onclick = () => void online.enter(this.linkRoom, this.myName());
    const row = el('div', 'hm-row', p);
    const solo = el('div', 'hm-btn primary', row, 'Play solo');
    solo.onclick = () => {
      Sfx.ui();
      this.game.setupSolo(this.myName() || 'You');
      this.game.startCountdown();
      this.show('none');
    };
    const create = el('div', 'hm-btn', row, 'Create room');
    create.onclick = () => void online.create(this.myName());
    const join = el('div', 'hm-join', p);
    this.codeInput = el('input', 'hm-input', join) as HTMLInputElement;
    this.codeInput.placeholder = 'CODE';
    this.codeInput.maxLength = 4;
    this.codeInput.addEventListener('input', () => { this.codeInput.value = this.codeInput.value.toUpperCase().replace(/[^A-Z]/g, ''); });
    const jb = el('div', 'hm-btn', join, 'Join room');
    jb.onclick = () => {
      if (this.codeInput.value.length !== 4) { this.codeInput.classList.add('bad'); setTimeout(() => this.codeInput.classList.remove('bad'), 400); return; }
      void online.join(this.codeInput.value, this.myName());
    };
    this.status = el('div', 'hm-status', p);
    el('div', 'hm-hint', p, 'Grab your ball, swing up to bowl');
    this.titleBtns = [solo, create, jb, this.linkBtn];
    return s;
  }

  // ---------------------------------------------------------------- lobby

  private buildLobby() {
    const s = el('div', 'hm-screen', this.root);
    const p = el('div', 'hm-panel', s);
    mark(p, true);
    const head = el('div', 'hm-head', p);
    el('span', 'lbl', head, 'Room code');
    this.lobbyCode = el('div', 'code', head, '----');
    this.copyBtn = el('div', 'hm-btn', head, 'Copy invite link');
    this.copyBtn.onclick = () => {
      void navigator.clipboard?.writeText(online.inviteUrl()).then(() => {
        this.copyBtn.textContent = 'Link copied';
        setTimeout(() => { this.copyBtn.textContent = 'Copy invite link'; }, 1600);
      });
    };
    this.lobbyName = this.buildNameInput(p, true);
    this.slots = el('div', 'hm-slots', p);
    this.lobbyNote = el('div', 'hm-note', p);
    const row = el('div', 'hm-row', p);
    this.startBtn = el('div', 'hm-btn primary', row, 'Start game');
    this.startBtn.onclick = () => { Sfx.ui(); online.toggleReady(); };
    const leave = el('div', 'hm-btn', row, 'Leave room');
    leave.onclick = () => this.leaveRoom();
    return s;
  }

  /** the name you've typed (remembered on this device), or '' */
  private myName() {
    // (or, opened from a Workmates space, your name there: `?name=`)
    try { return (localStorage.getItem(NAME_KEY) || new URLSearchParams(location.search).get('name') || '').trim().slice(0, 16); } catch { return ''; }
  }

  /**
   * Your name: on the title (used for solo and when you join a room), and in
   * the lobby, where changing it renames you in the room. Remembered on this
   * device. Blank: "You" solo, a bowling nickname online.
   */
  private buildNameInput(parent: HTMLElement, lobby = false) {
    const i = el('input', 'hm-input pm-name', parent) as HTMLInputElement;
    i.placeholder = lobby ? 'Your name (blank for a nickname)' : 'Your name';
    i.maxLength = 16;
    i.spellcheck = false;
    i.setAttribute('autocomplete', 'nickname');
    i.value = this.myName();
    const save = () => {
      const v = i.value.replace(/\s+/g, ' ').trim().slice(0, 16);
      try { localStorage.setItem(NAME_KEY, v); } catch { /* private mode */ }
      if (this.nameInput && this.nameInput !== i) this.nameInput.value = v;
      if (lobby) { if (v !== (online.me?.name ?? '')) online.rename(v); }
    };
    i.addEventListener('focus', () => i.select());   // (tap it to type a new one)
    i.addEventListener('change', save);
    i.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') i.blur(); });
    i.addEventListener('pointerdown', (e) => e.stopPropagation());
    return i;
  }

  private leaveRoom() {
    online.leave();
    this.game.setupSolo('You');
    this.game.toMenu();
    this.show('title');
  }

  private syncOnline() {
    this.status.textContent = online.error || online.status;
    this.status.classList.toggle('err', !!online.error);
    for (const b of this.titleBtns) b.classList.toggle('off', online.busy);
    const l = online.lobby;
    if (!l) {
      // the room closed under us
      if (this.screen === 'lobby' || (this.screen === 'results' && this.game.seats.some((s) => s.kind === 'remote'))) {
        this.game.setupSolo('You');
        this.game.toMenu();
        this.show('title');
      }
      return;
    }
    if (this.screen === 'title') this.show('lobby');
    this.lobbyCode.textContent = l.roomCode;
    // what the room calls you (unless you're typing a new one)
    if (document.activeElement !== this.lobbyName) this.lobbyName.value = online.me?.name ?? '';
    const [nr, na] = online.readyCount;
    this.startBtn.textContent = online.ready ? `Waiting ${nr}/${na}` : 'Start game';
    this.startBtn.classList.toggle('waiting', online.ready);
    this.lobbyNote.textContent = na === 1
      ? 'Share the code or link to bowl against your mates, or start now on your own.'
      : `${na} players. The game starts when everyone presses Start (${nr}/${na} ready).`;
    this.slots.textContent = '';
    for (let i = 0; i < online.maxPlayers; i++) {
      const pl = l.players[i];
      const slot = el('div', 'hm-slot' + (pl ? ' filled' : '') + (pl && pl.id === online.myId ? ' you' : ''), this.slots);
      slot.style.setProperty('--c', css(ACCENTS[i % ACCENTS.length]));
      if (pl) {
        const img = el('img', 'hm-av', slot) as HTMLImageElement;
        img.src = avatarUrl(pl.name); img.alt = '';
        el('div', 'n', slot, pl.name);
        const tags = [pl.id === online.myId ? 'You' : '', pl.id === l.hostId ? 'Host' : '', pl.ready ? 'Ready' : ''].filter(Boolean).join(' · ');
        el('div', 't' + (pl.ready ? ' ready' : ''), slot, tags || ' ');
      } else {
        el('div', 'hm-av empty', slot);
        el('div', 'n', slot, 'Open');
        el('div', 't', slot, 'Lane free');
      }
    }
    if (this.screen === 'results') this.fillResults();
  }

  // ---------------------------------------------------------------- results

  private buildResults() {
    const s = el('div', 'hm-screen', this.root);
    const p = el('div', 'hm-panel', s);
    el('div', 'hm-title', p, 'Final scores');
    this.resList = el('div', 'hm-list', p);
    this.resBest = el('div', 'hm-best', p);
    this.resNote = el('div', 'hm-note', p);
    const row = el('div', 'hm-row', p);
    this.againBtn = el('div', 'hm-btn primary', row, 'Play again');
    this.againBtn.onclick = () => {
      Sfx.ui();
      if (online.inRoom) { online.toggleReady(); return; }
      this.game.startCountdown();
      this.show('none');
    };
    this.exitBtn = el('div', 'hm-btn', row, 'Home');
    this.exitBtn.onclick = () => {
      if (online.inRoom) { this.leaveRoom(); return; }
      this.game.toMenu();
      this.show('title');
    };
    return s;
  }

  private fillResults() {
    this.resList.textContent = '';
    this.standings.forEach((r) => {
      // tied scores share a place (1, 1, 3)
      const rank = 1 + this.standings.filter((x) => x.score > r.score).length;
      const row = el('div', `hm-res r${rank}` + (r.me ? ' me' : ''), this.resList);
      el('div', 'rk', row, String(rank));
      const img = el('img', 'hm-av', row) as HTMLImageElement;
      img.src = avatarUrl(r.name); img.alt = '';
      const n = el('div', 'n', row, r.name);
      if (r.me) el('small', '', n, 'YOU');
      else if (r.bot) el('small', '', n, 'CPU');
      el('div', 's', row, String(r.score));
    });
    this.resBest.textContent = `Your best: ${this.game.best}`;
    const inRoom = online.inRoom;
    this.exitBtn.textContent = inRoom ? 'Leave room' : 'Home';
    if (inRoom) {
      const [nr, na] = online.readyCount;
      this.againBtn.textContent = online.ready ? `Waiting ${nr}/${na}` : 'Play again';
      this.againBtn.classList.toggle('waiting', online.ready);
      this.resNote.textContent = `${nr} of ${na} ready. The next game starts when everyone presses Play again.`;
    } else {
      this.againBtn.textContent = 'Play again';
      this.againBtn.classList.remove('waiting');
      this.resNote.textContent = '';
    }
  }

  // ---------------------------------------------------------------- HUD

  private tipEl!: HTMLDivElement;
  private waitEl!: HTMLDivElement;

  private buildHud() {
    this.hud = el('div', 'hm-hud', this.root);
    this.sheets = el('div', 'pm-sheets', this.hud);
    this.toastEl = el('div', 'hm-toast', this.hud);
    this.tipEl = el('div', 'hm-tip', this.hud, 'Grab your ball · swing up to bowl · curve your swing to hook');
    this.waitEl = el('div', 'pm-wait', this.hud, 'Waiting for the others');
    const quit = el('div', 'hm-btn hm-quit', this.hud, online.inRoom ? 'Leave' : 'Quit');
    quit.onclick = () => {
      if (online.inRoom) { this.leaveRoom(); return; }
      this.game.toMenu();
      this.show('title');
    };
  }

  toast(text: string, big = false) {
    const t = this.toastEl;
    t.textContent = text;
    t.classList.toggle('big', big);
    t.classList.remove('show');
    void t.offsetWidth;
    t.classList.add('show');
  }

  /** the live score sheets, rebuilt only when a roll lands or the line-up changes */
  update() {
    this.waitEl.classList.toggle('on', this.screen === 'none' && this.game.waitingForOthers);
    if (this.screen !== 'none') return;
    const g = this.game;
    // the how-to line: through the countdown and the first 10 s of play, then it fades
    const tip = g.phase === 'countdown' || (g.phase === 'playing' && g.playT < TIP_SECONDS);
    this.tipEl.classList.toggle('on', tip);
    const seats = g.seats.filter((s) => s.kind !== 'empty');
    const key = seats.map((s) => s.id + ':' + s.sheet.rolls.join(',') + ':' + s.sheet.position.frame).join('|');
    if (key === this.chipKey) return;
    this.chipKey = key;
    this.sheets.textContent = '';
    this.sheets.classList.toggle('many', seats.length > 2);
    for (const s of seats) {
      const row = el('div', 'pm-row' + (s.kind === 'me' ? ' me' : ''), this.sheets);
      row.style.setProperty('--c', css(ACCENTS[s.lane.index]));
      const who = el('div', 'pm-who', row);
      const img = el('img', '', who) as HTMLImageElement;
      img.src = avatarUrl(s.name); img.alt = '';
      el('span', '', who, s.kind === 'me' ? (s.name && s.name !== 'You' ? `${s.name} (You)` : 'You') : s.name);
      const now = s.sheet.position.frame;
      s.sheet.frames().forEach((f, k) => {
        const cell = el('div', 'pm-f' + (k === 9 ? ' tenth' : '') + (k === now ? ' now' : ''), row);
        const mk = el('div', 'mk', cell);
        const n = k === 9 ? 3 : 2;
        for (let b = 0; b < n; b++) {
          const m = f.marks[b] ?? '';
          el('span', m === 'X' || m === '/' ? 'hit' : '', mk, m);
        }
        el('div', 'tot', cell, f.total != null ? String(f.total) : '');
      });
      el('div', 'pm-total', row, String(s.sheet.total));
    }
  }
}
