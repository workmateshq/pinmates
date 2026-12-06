/**
 * Pinmates online: rooms, the ready-up, and the two things a game sends —
 * shots (so everyone sees your ball roll down your lane) and rolls (your
 * score sheet and the pins you left, which everyone's copy of your lane
 * snaps to, so nobody's physics decides anyone else's score).
 *
 * A room's slots are its lobby order; each player bowls on their own lane.
 */
import { Net, normaliseRoomName } from './Net';
import { MAX_PLAYERS, type LobbyPayload, type RoomPlayer } from './Room';


export function avatarUrl(name: string) {
  return `https://api.dicebear.com/10.x/initial-face/svg?seed=${encodeURIComponent(name || 'player')}`;
}

export interface ShotMsg { from: string; p: number[]; v: number[]; w: number[] }
export interface RollMsg { from: string; rolls: number[]; mask: number; rack: 'full' | 'keep' | 'done'; score: number }

class Online {
  private net = new Net();
  lobby: LobbyPayload | null = null;
  myId = '';
  busy = false;
  status = '';
  error = '';
  /** a link room (/pinmates/mate): re-entered if its host leaves */
  linkRoom = '';
  /** the lineup of the round in play (lobby order at 'go') */
  lineup: RoomPlayer[] = [];

  onChange: () => void = () => {};
  onRound: (lineup: RoomPlayer[]) => void = () => {};
  onShot: (m: ShotMsg) => void = () => {};
  onRoll: (m: RollMsg) => void = () => {};

  constructor() {
    this.net.on('status', (s: string) => { this.status = s; this.onChange(); });
    this.net.on('lobbyUpdate', (l: LobbyPayload) => { this.lobby = l; this.onChange(); this.maybeStart(); });
    this.net.on('go', (m: { lineup: RoomPlayer[] }) => this.startRound(m.lineup));
    this.net.on('shot', (m: ShotMsg) => this.onShot(m));
    this.net.on('roll', (m: RollMsg) => this.onRoll(m));
    this.net.on('disconnect', (why: string) => this.closed(why));
  }

  /**
   * The name the room gave you (nobody types one). Kept so that re-entering a
   * link room after its host leaves asks for the same name back.
   */
  name = '';

  get inRoom() { return !!this.lobby; }
  get isHost() { return !!this.lobby && this.lobby.hostId === this.myId; }
  get maxPlayers() { return MAX_PLAYERS; }
  get me(): RoomPlayer | undefined { return this.lobby?.players.find((p) => p.id === this.myId); }
  get ready() { return !!this.me?.ready; }
  get readyCount(): [number, number] {
    const ps = this.lobby?.players ?? [];
    return [ps.filter((p) => p.ready).length, ps.length];
  }

  /** this device's slot in the round in play */
  get mySlot() { return Math.max(0, this.lineup.findIndex((p) => p.id === this.myId)); }

  inviteUrl(): string {
    const code = this.lobby?.roomCode ?? '';
    const base = location.origin + location.pathname.replace(/[^/]*$/, '');
    return `${base}${code.toLowerCase()}`;
  }

  private async run(p: Promise<any>) {
    this.busy = true; this.error = ''; this.onChange();
    const res = await p;
    this.busy = false;
    if (res.ok) {
      this.myId = res.playerId;
      this.lobby = { roomCode: res.roomCode, hostId: res.hostId, phase: res.phase, players: res.players };
      this.name = this.lobby.players.find((p) => p.id === this.myId)?.name ?? this.name;
      this.status = '';
    } else if (res.error !== 'Cancelled.') {
      this.error = res.error;
      this.status = '';
    }
    this.onChange();
    return res.ok;
  }

  create(name: string) { this.linkRoom = ''; return this.run(this.net.create(name)); }
  join(code: string, name: string) { this.linkRoom = ''; return this.run(this.net.join(code.toUpperCase(), name)); }
  enter(room: string, name: string) {
    const r = normaliseRoomName(room);
    if (!r) { this.error = 'Room names are 2-16 letters, numbers or dashes.'; this.onChange(); return Promise.resolve(false); }
    this.linkRoom = r;
    return this.run(this.net.enter(r, name));
  }

  leave() {
    this.linkRoom = '';
    this.net.leave();
    this.lobby = null;
    this.lineup = [];
    this.status = ''; this.error = '';
    this.onChange();
  }

  /** in the lobby: change what I'm called (blank: the room picks a nickname) */
  rename(name: string) {
    if (!this.lobby) return;
    this.net.send({ type: 'rename', name });
  }

  toggleReady() {
    if (!this.lobby) return;
    this.net.send({ type: 'ready', on: !this.ready });
  }

  /** host: start the round once everyone is in */
  private maybeStart() {
    const l = this.lobby;
    if (!l || !this.isHost || this.roundLive) return;
    if (l.players.length && l.players.every((p) => p.ready)) {
      const lineup = l.players.slice(0, MAX_PLAYERS).map((p) => ({ id: p.id, name: p.name }));
      this.net.send({ type: 'go', lineup });
      this.startRound(lineup);
    }
  }

  /** set by the game while a round (countdown included) is running */
  roundLive = false;

  private startRound(lineup: RoomPlayer[]) {
    this.lineup = lineup;
    this.onRound(lineup);
  }

  /** host: the round is over, the room can take new players again */
  roundOver() {
    if (this.isHost) this.net.send({ type: 'lobby' });
  }

  sendShot(p: number[], v: number[], w: number[]) { this.net.send({ type: 'shot', p, v, w }); }
  sendRoll(rolls: number[], mask: number, rack: string, score: number) { this.net.send({ type: 'roll', rolls, mask, rack, score }); }

  private closed(why: string) {
    const link = this.linkRoom;
    const order = this.lobby?.players.map((p) => p.id) ?? [];
    const idx = Math.max(0, order.indexOf(this.myId));
    this.lobby = null;
    this.lineup = [];
    this.roundLive = false;
    if (link) {
      // A link room outlives its host: re-enter it, the next in line first,
      // so one of us becomes the new host and the rest join them.
      this.status = 'The host left. Reopening the room...';
      this.onChange();
      setTimeout(() => { if (!this.lobby) void this.enter(link, this.name || 'Player'); }, 300 + idx * 1500);
      return;
    }
    this.error = why;
    this.onChange();
  }
}

export const online = new Online();
