/**
 * Pinmates' online room. It runs in the HOST's browser; `Net.ts` does the
 * networking. Same shape as Kartmates' GameRoom.
 *
 * Every player bowls on their own lane on their own screen, so the room only
 * keeps who is here and which phase it is in, and relays:
 *   a player's shot (where the ball left the hand, its velocity and spin) ->
 *     everyone else, so their copy of that lane rolls the same ball,
 *   a player's roll (their score sheet and the pins left standing) -> everyone
 *     else, so every copy of that lane ends up with the same pins and score,
 *   the host's 'go' (start a round, with a start time) -> everyone.
 *
 * Phases: 'lobby' (gathering; mates can join) and 'round' (nobody new joins).
 */

export const MAX_PLAYERS = 4;
/** no I or O, so a code read aloud cannot be misheard */
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

export function generateRoomCode(): string {
  let code = '';
  for (let i = 0; i < 4; i++) code += ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)];
  return code;
}

/**
 * A player who hasn't typed a name gets one of these bowling alley
 * nicknames. Names are at most 16 characters (cleanName).
 */
export const PIN_NAMES = [
  'STRIKER', 'HOOKSHOT', 'SPLITZ', 'TURKEY', 'KINGPIN', 'POCKET', 'HEADPIN', 'BACKUP',
  'BIG FOUR', 'SPARKY', 'ROLLO', 'DUTCH', 'HAMBONE', 'BUMPERS', 'BROOKLYN', 'WASHOUT',
  'LUCKY', 'RICOCHET', 'THE DUDE', 'SANDBAG', 'CRANKER', 'STROKER', 'TWEENER', 'LOFTER',
]

export function cleanName(name: unknown): string {
  return String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 16) || 'Player';
}

/** `ready`: pressed Start (in the lobby) or Play again (on the results) */
export interface RoomPlayer { id: string; name: string; ready?: boolean; score?: number }
export interface LobbyPayload {
  roomCode: string;
  hostId: string;
  phase: 'lobby' | 'round';
  players: RoomPlayer[];
}
export type Msg = { type: string; [k: string]: unknown };

interface Hooks {
  broadcast(ev: string, data: unknown): void;
  send(id: string, ev: string, data: unknown): void;
}

export class GameRoom {
  readonly code: string;
  hostId = '';
  phase: 'lobby' | 'round' = 'lobby';
  private players = new Map<string, RoomPlayer>();
  private order: string[] = [];
  private hooks: Hooks;

  constructor(code: string, hooks: Hooks) {
    this.code = code;
    this.hooks = hooks;
  }

  join(id: string, name: unknown): { ok: true; payload: LobbyPayload & { playerId: string } } | { ok: false; error: string } {
    if (this.players.has(id)) return { ok: false, error: 'Already in this room.' };
    if (this.players.size >= MAX_PLAYERS) return { ok: false, error: 'This room is full (four players).' };
    if (this.phase === 'round') return { ok: false, error: 'A round is under way in this room. Try again when it ends.' };
    // the name they typed (made unique), or a free nickname from the list
    this.players.set(id, { id, name: this.nameFor(id, name), ready: false, score: 0 });
    this.order.push(id);
    if (!this.hostId) this.hostId = id;
    return { ok: true, payload: { playerId: id, ...this.lobbyPayload() } };
  }

  /** `want` if it's free (or "WANT 2"...), or with nothing typed, a free nickname */
  private nameFor(id: string, want: unknown): string {
    const used = new Set([...this.players.values()].filter((p) => p.id !== id).map((p) => p.name.toUpperCase()));
    const typed = String(want ?? '').replace(/\s+/g, ' ').trim().slice(0, 16);
    if (typed) {
      if (!used.has(typed.toUpperCase())) return typed;
      for (let i = 2; ; i++) { const n = `${typed.slice(0, 14)} ${i}`; if (!used.has(n.toUpperCase())) return n; }
    }
    const free = PIN_NAMES.filter((x) => !used.has(x));
    if (free.length) return free[Math.floor(Math.random() * free.length)];
    let i = 1; while (used.has(`PLAYER ${i}`)) i++;
    return `PLAYER ${i}`;
  }

  leave(id: string) {
    if (!this.players.delete(id)) return;
    this.order = this.order.filter((p) => p !== id);
    if (!this.players.size) return;
    this.broadcastLobby();
  }

  /** Every message in or out of a round goes through here. */
  input(id: string, msg: Msg) {
    const me = this.players.get(id);
    if (!me || !msg || typeof msg !== 'object') return;
    const others = (fn: (pid: string) => void) => this.order.forEach((pid) => { if (pid !== id) fn(pid); });
    switch (msg.type) {
      case 'shot': // my ball left my hand: everyone else rolls it on my lane
        others((pid) => this.hooks.send(pid, 'shot', { ...msg, from: id }));
        return;
      case 'roll': // my ball has settled: my sheet and the pins left
        me.score = Math.max(0, Math.floor(Number(msg.score) || 0));
        others((pid) => this.hooks.send(pid, 'roll', { ...msg, from: id }));
        return;
      case 'rename': // in the lobby: what I want to be called
        if (this.phase === 'round') return;
        me.name = this.nameFor(id, msg.name) ;
        this.broadcastLobby();
        return;
      case 'ready': // "I'm in for the next round" (or not, again)
        me.ready = !!msg.on;
        this.broadcastLobby();
        return;
      case 'go':
      case 'lobby':
        if (id !== this.hostId) return;
        this.phase = msg.type === 'go' ? 'round' : 'lobby';
        this.players.forEach((p) => { p.ready = false; if (msg.type === 'go') p.score = 0; });
        others((pid) => this.hooks.send(pid, msg.type, msg));
        this.broadcastLobby();
        return;
    }
  }

  lobbyPayload(): LobbyPayload {
    return {
      roomCode: this.code,
      hostId: this.hostId,
      phase: this.phase,
      players: this.order.map((id) => ({ ...this.players.get(id)! })),
    };
  }

  broadcastLobby() { this.hooks.broadcast('lobbyUpdate', this.lobbyPayload()); }
}
