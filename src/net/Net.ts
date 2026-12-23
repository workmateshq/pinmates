/**
 * Peer-to-peer networking for Pinmates. No game server: ported from Roast
 * Royale's js/net/net.js.
 *
 * - The host's browser runs the `GameRoom` and registers the PeerJS id
 *   `pinmates-v1-<CODE>`, so the 4-letter room code is all mates need.
 * - Guests open a WebRTC data channel to the host. They send their shots and scores and
 *   the host relays them to everyone else.
 *
 * - When peer to peer is blocked (VPNs, company networks), mates get in through
 *   Workmates' relay instead (Relay.ts): the host's room is on both, and a
 *   guest who can't reach the host directly tries the relay.
 *
 * Simpler than Roast Royale's on purpose: no link rooms and no host handover.
 * If the host leaves, the room closes and everyone is told.
 */
import Peer from 'peerjs';
import { GameRoom, generateRoomCode, type LobbyPayload, type Msg } from './Room';
import { RelayHost, connectRelayGuest, turnCredentialsUrl, type Conn } from './Relay';

const PEER_PREFIX = 'pinmates-v1-';
const CONNECT_TIMEOUT_MS = 12000;
/** a host with a relay room, or a guest, gives the PeerJS server this long before going by the relay */
const QUICK_TIMEOUT_MS = 6000;
/** once the matchmaking server has answered, how long to wait for the room's host */
const HOST_TIMEOUT_MS = 6000;
const SERVER_UNREACHABLE =
  "Couldn't reach the matchmaking server. A work network, VPN or ad blocker may be blocking it.";
const HOST_UNREACHABLE =
  "Found the room but couldn't connect to the host. A firewall or VPN may be blocking peer-to-peer connections.";

/**
 * Relay (TURN) server for players whose networks block direct connections: a
 * URL returning a JSON array of RTCIceServer objects. Empty means Workmates'
 * own (/mates-turn, next to its relay), which answers [] until its TURN server
 * is set up; then direct connections only, as before.
 */
const TURN_CREDENTIALS_URL = '';

const ROOM_NAME_RE = /^[A-Z0-9](?:[A-Z0-9-]{0,14}[A-Z0-9])$/;
/** 'mate' -> 'MATE'; null if it can't be a room name */
export function normaliseRoomName(name: unknown): string | null {
  const upper = String(name ?? '').trim().toUpperCase();
  return ROOM_NAME_RE.test(upper) ? upper : null;
}

export type JoinResult = ({ ok: true; playerId: string } & LobbyPayload) | { ok: false; error: string; notFound?: boolean };
type Handler = (data: any) => void;

let iceServersPromise: Promise<RTCIceServer[]> | null = null;
let iceServersAt = 0;
/** TURN logins last 6 hours: fetch fresh ones once these are an hour old */
const ICE_REFRESH_MS = 60 * 60 * 1000;
function getIceServers(): Promise<RTCIceServer[]> {
  if (iceServersPromise && Date.now() - iceServersAt < ICE_REFRESH_MS) return iceServersPromise;
  iceServersAt = Date.now();
  iceServersPromise = (async () => {
    const stun: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
    const url = TURN_CREDENTIALS_URL || turnCredentialsUrl();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      const relays = await res.json();
      return Array.isArray(relays) ? [...stun, ...relays] : stun;
    } catch (err) {
      console.warn('Relay (TURN) credentials unavailable; using direct connections only.', err);
      return stun;
    }
  })();
  return iceServersPromise;
}

export class Net {
  mode: 'host' | 'client' | null = null;
  localId = '';
  private handlers: Record<string, Handler[]> = {};
  private peer: Peer | null = null;
  private room: GameRoom | null = null;
  private hostConn: Conn | null = null;
  private conns = new Map<string, Conn>();
  /** the host's room on Workmates' relay, for mates who can't connect directly */
  private relay: RelayHost | null = null;
  /** each create/join bumps this so a stale attempt's late answer is dropped */
  private attempt = 0;
  /** bumped by leave(), so a link-room retry loop stops when the player gives up */
  private leaves = 0;

  constructor() {
    addEventListener('pagehide', () => this.teardown());
  }

  get isHost() { return this.mode === 'host'; }

  on(ev: string, fn: Handler) {
    (this.handlers[ev] ??= []).push(fn);
  }

  private dispatch(ev: string, data: unknown) {
    (this.handlers[ev] || []).forEach((fn) => fn(data));
  }

  leave() {
    this.attempt++;
    this.leaves++;
    this.teardown();
  }

  private teardown() {
    const { peer, hostConn, relay } = this;
    const conns = [...this.conns.values()];
    this.relay = null;
    this.mode = null;
    this.peer = null;
    this.room = null;
    this.hostConn = null;
    this.localId = '';
    this.conns.clear();
    conns.forEach((c) => c.close());
    hostConn?.close();
    peer?.destroy();
    relay?.stop();
  }

  /** Send a game message. The host hands it straight to its own room. */
  send(msg: Msg) {
    if (this.mode === 'host' && this.room) this.room.input(this.localId, msg);
    else if (this.mode === 'client' && this.hostConn?.open) this.hostConn.send({ ev: 'input', args: [msg] });
  }

  // ---------------------------------------------------------------- host

  private deliverLocal(ev: string, data: unknown) {
    this.dispatch(ev, typeof structuredClone === 'function' ? structuredClone(data) : JSON.parse(JSON.stringify(data)));
  }

  private hostSend(id: string, ev: string, data: unknown) {
    if (id === this.localId) return this.deliverLocal(ev, data);
    const conn = this.conns.get(id);
    if (conn?.open) conn.send({ ev, data });
  }

  private hostBroadcast(ev: string, data: unknown) {
    this.deliverLocal(ev, data);
    this.conns.forEach((conn) => { if (conn.open) conn.send({ ev, data }); });
  }

  private acceptConnection(conn: Conn) {
    conn.on('data', (raw) => {
      const msg = raw as any;
      if (!this.room || !msg || typeof msg !== 'object') return;
      const id = conn.peer;
      if (msg.ev === 'joinRoom') {
        const res = this.room.join(id, msg.name);
        conn.send({ ack: msg.ack, res: res.ok ? { ok: true, ...res.payload } : res });
        if (res.ok) {
          this.conns.set(id, conn);
          this.room.broadcastLobby();
        } else {
          setTimeout(() => conn.close(), 500);
        }
        return;
      }
      if (!this.conns.has(id)) return;
      if (msg.ev === 'input' && Array.isArray(msg.args)) this.room.input(id, msg.args[0]);
      else if (msg.ev === 'leaveRoom') conn.close();
    });
    conn.on('close', () => {
      if (this.conns.get(conn.peer) !== conn) return;
      this.conns.delete(conn.peer);
      this.room?.leave(conn.peer);
    });
    conn.on('error', (err) => console.warn('Player connection error', err));
  }

  async create(name: string): Promise<JoinResult> {
    const mine = ++this.attempt;
    const ice = await getIceServers();
    for (let tries = 0; tries < 5; tries++) {
      if (mine !== this.attempt) return { ok: false, error: 'Cancelled.' };
      const res = await this.tryCreate(name, ice, mine);
      if (res !== 'taken') return res;
    }
    return { ok: false, error: "Couldn't find a free room code. Try again." };
  }

  /**
   * A link room (/pinmates/mate, ?room=mate): join it if someone is hosting
   * it, otherwise become its host. Two people arriving at once both find it
   * empty; one wins the name and the other joins them on the next pass.
   */
  async enter(room: string, name: string): Promise<JoinResult> {
    const code = normaliseRoomName(room);
    if (!code) return { ok: false, error: 'Room names are 2-16 letters, numbers or dashes.' };
    const gen = this.leaves;
    for (let tries = 0; tries < 4; tries++) {
      if (gen !== this.leaves) return { ok: false, error: 'Cancelled.' };
      const res = await this.join(code, name);
      if (res.ok || !(res as { notFound?: boolean }).notFound) return res;
      const mine = this.attempt;
      const made = await this.tryCreate(name, await getIceServers(), mine, code);
      if (made !== 'taken') return made;
      if (mine !== this.attempt) return { ok: false, error: 'Cancelled.' };
      this.dispatch('status', 'Someone just opened the room. Joining them...');
      await new Promise((r) => setTimeout(r, 800 + Math.random() * 700));
    }
    return { ok: false, error: "Couldn't get into the room. Try again in a moment." };
  }

  private async tryCreate(name: string, ice: RTCIceServer[], mine: number, fixed?: string): Promise<JoinResult | 'taken'> {
    this.teardown();
    const code = fixed || generateRoomCode();
    this.dispatch('status', 'Opening a room...');
    // The relay first: it says whether the code is free even when the PeerJS server can't be reached.
    const relay = await RelayHost.open(PEER_PREFIX + code, (c) => this.acceptConnection(c));
    if (mine !== this.attempt) {
      if (relay instanceof RelayHost) relay.stop();
      return { ok: false, error: 'Cancelled.' };
    }
    if (relay === 'taken') return 'taken';
    this.teardown();
    this.relay = relay;
    return new Promise((resolve) => {
      const p = new Peer(PEER_PREFIX + code, { debug: 0, config: { iceServers: ice } });
      this.peer = p;
      let done = false;
      const finish = (r: JoinResult | 'taken') => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (mine !== this.attempt) return resolve({ ok: false, error: 'Cancelled.' });
        if (r === 'taken' || !r.ok) this.teardown();
        resolve(r);
      };
      const host = (id: string) => {
        this.mode = 'host';
        this.localId = id;
        this.room = new GameRoom(code, {
          broadcast: (ev, data) => this.hostBroadcast(ev, data),
          send: (to, ev, data) => this.hostSend(to, ev, data),
        });
        const res = this.room.join(id, name);
        if (!res.ok) return finish({ ok: false, error: (res as { error: string }).error });
        finish({ ok: true, ...res.payload });
        this.room.broadcastLobby();
      };
      // Can't reach the PeerJS server: host on the relay alone, if it's there.
      const unreachable = () => {
        if (!this.relay) return finish({ ok: false, error: SERVER_UNREACHABLE });
        if (this.peer === p) this.peer = null;
        p.destroy();
        host(PEER_PREFIX + code);
      };
      const timer = setTimeout(unreachable, this.relay ? QUICK_TIMEOUT_MS : CONNECT_TIMEOUT_MS);
      p.on('open', (id) => {
        if (this.peer !== p || done) return;
        host(id);
      });
      p.on('connection', (c) => this.acceptConnection(c));
      // Losing the signalling server doesn't drop anyone already connected;
      // reconnect so new mates can still join.
      p.on('disconnected', () => { if (this.peer === p && !p.destroyed) p.reconnect(); });
      p.on('error', (err: any) => {
        if (this.peer !== p) return;
        if (this.mode === 'host') return console.warn('PeerJS error', err);
        if (err.type === 'unavailable-id') return finish('taken');
        if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(err.type)) return unreachable();
        finish({ ok: false, error: `Couldn't create a room (${err.type || err.message}).` });
      });
    });
  }

  // ---------------------------------------------------------------- guest

  /** Straight to the host if we can; through Workmates' relay if not. */
  async join(code: string, name: string): Promise<JoinResult> {
    const direct = await this.joinDirect(code, name);
    if (direct.ok || (direct as { error: string }).error === 'Cancelled.') return direct;
    const mine = this.attempt;
    this.dispatch('status', 'Trying another way in...');
    const conn = await connectRelayGuest(PEER_PREFIX + code);
    if (mine !== this.attempt) {
      if (conn && conn !== 'nohost') conn.close();
      return { ok: false, error: 'Cancelled.' };
    }
    if (conn === null) return direct;
    if (conn === 'nohost') return { ok: false, notFound: true, error: `Room ${code} not found.` };
    this.teardown();
    this.hostConn = conn;
    return new Promise((resolve) => {
      let done = false;
      const finish = (r: JoinResult) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (mine !== this.attempt) return resolve({ ok: false, error: 'Cancelled.' });
        if (!r.ok) this.teardown();
        resolve(r);
      };
      const timer = setTimeout(() => finish({ ok: false, error: HOST_UNREACHABLE }), HOST_TIMEOUT_MS);
      this.dispatch('status', 'Joining...');
      this.wireHostConn(conn, () => conn.peer, finish);
      conn.send({ ev: 'joinRoom', ack: 1, name });
    });
  }

  /** The guest's line to the host (PeerJS or relay): the join answer, then the game. */
  private wireHostConn(conn: Conn, myId: () => string, finish: (r: JoinResult) => void) {
    conn.on('data', (raw) => {
      const msg = raw as any;
      if (!msg || typeof msg !== 'object') return;
      if (msg.ack) {
        if (msg.res?.ok) {
          this.mode = 'client';
          this.localId = myId();
        }
        return finish(msg.res || { ok: false, error: 'Unexpected reply from the host.' });
      }
      if (!msg.ev || this.mode !== 'client') return;
      this.dispatch(msg.ev, msg.data);
    });
    conn.on('close', () => {
      if (this.hostConn !== conn) return;
      if (this.mode === 'client') {
        this.teardown();
        this.dispatch('disconnect', 'The host left, so the room has closed.');
        return;
      }
      finish({ ok: false, error: HOST_UNREACHABLE });
    });
  }

  private async joinDirect(code: string, name: string): Promise<JoinResult> {
    const mine = ++this.attempt;
    const ice = await getIceServers();
    if (mine !== this.attempt) return { ok: false, error: 'Cancelled.' };
    this.teardown();
    this.dispatch('status', 'Connecting...');
    return new Promise((resolve) => {
      const p = new Peer({ debug: 0, config: { iceServers: ice } });
      this.peer = p;
      let stage: 'server' | 'host' = 'server';
      let done = false;
      const finish = (r: JoinResult) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (mine !== this.attempt) return resolve({ ok: false, error: 'Cancelled.' });
        if (!r.ok) this.teardown();
        resolve(r);
      };
      let timer = setTimeout(() => finish({ ok: false, error: SERVER_UNREACHABLE }), QUICK_TIMEOUT_MS);

      p.on('open', () => {
        if (this.peer !== p) return;
        stage = 'host';
        clearTimeout(timer);
        timer = setTimeout(() => finish({ ok: false, error: HOST_UNREACHABLE }), HOST_TIMEOUT_MS);
        this.dispatch('status', 'Looking for the room...');
        const conn = p.connect(PEER_PREFIX + code, { reliable: true, serialization: 'json' });
        this.hostConn = conn;
        conn.on('open', () => {
          this.dispatch('status', 'Joining...');
          conn.send({ ev: 'joinRoom', ack: 1, name });
        });
        this.wireHostConn(conn, () => p.id, finish);
      });
      p.on('error', (err: any) => {
        if (this.peer !== p) return;
        if (err.type === 'peer-unavailable') return finish({ ok: false, notFound: true, error: `Room ${code} not found.` });
        if (this.mode === 'client') {
          this.teardown();
          this.dispatch('disconnect', 'Lost the connection to the room.');
          return;
        }
        const unreachable = stage === 'server' || ['network', 'server-error', 'socket-error', 'socket-closed'].includes(err.type);
        finish({ ok: false, error: unreachable ? SERVER_UNREACHABLE : `Couldn't connect (${err.type || err.message}).` });
      });
    });
  }
}
