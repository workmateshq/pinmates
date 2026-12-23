/**
 * The fallback when peer to peer is blocked (VPNs and company networks often
 * block WebRTC and the public PeerJS server): the same messages, passed along
 * by Workmates' relay (lib/server/mates-relay.js in the workmates repo) over a
 * WebSocket to workmateshq.com.
 *
 * A relayed player looks just like a PeerJS DataConnection to Net (peer, open,
 * send, close, on), so the host's room code doesn't care how a mate got in.
 */

/** the bits of a PeerJS DataConnection that Net uses */
export interface Conn {
  readonly peer: string;
  readonly open: boolean;
  send(data: unknown): void;
  close(): void;
  on(ev: 'open' | 'data' | 'close' | 'error', fn: (arg?: any) => void): unknown;
}

const OPEN_TIMEOUT_MS = 6000;

/** workmateshq.com's relay; a local one with ?relay=ws://localhost:3999/mates-relay when testing on localhost */
export function relayUrl(): string {
  const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  const override = new URLSearchParams(location.search).get('relay');
  if (local && override) return override;
  // Served by Workmates itself (workmateshq.com, or workmates.onrender.com where that's blocked): its own relay.
  if (location.protocol === 'https:' && !/\.github\.io$/.test(location.hostname)) return `wss://${location.host}/mates-relay`;
  return 'wss://workmateshq.com/mates-relay';
}

/** Workmates' TURN logins (GET /mates-turn), on the same server as its relay: [] until a TURN server is set up */
export function turnCredentialsUrl(): string {
  return relayUrl().replace(/^ws/, 'http').replace(/\/mates-relay$/, '/mates-turn');
}

class Emitter {
  private handlers: Record<string, ((arg?: any) => void)[]> = {};
  on(ev: string, fn: (arg?: any) => void) {
    (this.handlers[ev] ??= []).push(fn);
    return this;
  }
  protected emit(ev: string, arg?: unknown) {
    (this.handlers[ev] || []).slice().forEach((fn) => fn(arg));
  }
}

/** Opens a socket and waits for the relay's first answer ({t:'open'}, {t:'taken'}, ...); null if it can't be reached. */
function openSocket(role: 'host' | 'guest', room: string): Promise<{ ws: WebSocket; first: any } | null> {
  return new Promise((resolve) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(`${relayUrl()}?role=${role}&room=${encodeURIComponent(room)}`);
    } catch {
      return resolve(null);
    }
    const timer = setTimeout(() => { ws.close(); resolve(null); }, OPEN_TIMEOUT_MS);
    ws.onmessage = (e) => {
      clearTimeout(timer);
      ws.onmessage = null;
      let first: any = null;
      try { first = JSON.parse(String(e.data)); } catch { /* not ours */ }
      resolve({ ws, first });
    };
    ws.onclose = () => { clearTimeout(timer); resolve(null); };
  });
}

// ---------------------------------------------------------------- host

/** A relayed mate, as the host sees them. */
class HostSideConn extends Emitter implements Conn {
  open = true;
  constructor(readonly peer: string, private ws: WebSocket) { super(); }
  send(d: unknown) {
    if (this.open && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: 'msg', to: this.peer, d }));
  }
  close() {
    if (!this.open) return;
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: 'kick', to: this.peer }));
    this.closed();
  }
  /** (from the relay) */
  data(d: unknown) { if (this.open) this.emit('data', d); }
  closed() {
    if (!this.open) return;
    this.open = false;
    this.emit('close');
  }
}

/**
 * The host's room on the relay, alongside its PeerJS one. If the relay drops
 * (a Workmates deploy, say), its mates are let go and the room is claimed
 * again so new mates can still get in.
 */
export class RelayHost {
  private ws: WebSocket;
  private conns = new Map<string, HostSideConn>();
  private stopped = false;

  private constructor(ws: WebSocket, private room: string, private onConnection: (c: Conn) => void) {
    this.ws = ws;
    this.listen();
  }

  /** Claims `room` on the relay: a RelayHost, 'taken' if someone else hosts it, or null if the relay can't be reached. */
  static async open(room: string, onConnection: (c: Conn) => void): Promise<RelayHost | 'taken' | null> {
    const res = await openSocket('host', room);
    if (!res) return null;
    if (res.first?.t === 'open') return new RelayHost(res.ws, room, onConnection);
    res.ws.close();
    return res.first?.t === 'taken' ? 'taken' : null;
  }

  private listen() {
    const ws = this.ws;
    ws.onmessage = (e) => {
      let m: any;
      try { m = JSON.parse(String(e.data)); } catch { return; }
      if (m?.t === 'join' && typeof m.id === 'string') {
        const c = new HostSideConn(m.id, ws);
        this.conns.set(m.id, c);
        this.onConnection(c);
      } else if (m?.t === 'msg') {
        this.conns.get(m.from)?.data(m.d);
      } else if (m?.t === 'leave') {
        const c = this.conns.get(m.id);
        this.conns.delete(m.id);
        c?.closed();
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      const conns = [...this.conns.values()];
      this.conns.clear();
      conns.forEach((c) => c.closed());
      if (!this.stopped) setTimeout(() => this.reclaim(), 3000);
    };
  }

  private async reclaim() {
    if (this.stopped) return;
    const res = await openSocket('host', this.room);
    if (this.stopped) return res?.ws.close();
    if (res?.first?.t === 'open') {
      this.ws = res.ws;
      this.listen();
    } else {
      res?.ws.close();
      setTimeout(() => this.reclaim(), 10000);
    }
  }

  stop() {
    this.stopped = true;
    this.ws.close();
  }
}

// ---------------------------------------------------------------- guest

/** The guest's line to the host, through the relay. */
class GuestConn extends Emitter implements Conn {
  open = true;
  constructor(readonly peer: string, private ws: WebSocket) {
    super();
    ws.onmessage = (e) => {
      let m: any;
      try { m = JSON.parse(String(e.data)); } catch { return; }
      if (m?.t === 'msg') this.emit('data', m.d);
    };
    ws.onclose = () => {
      if (!this.open) return;
      this.open = false;
      this.emit('close');
    };
  }
  send(d: unknown) {
    if (this.open && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(d));
  }
  close() {
    this.ws.close();
  }
}

/** Joins `room` through the relay: a connection (its `peer` is this player's relay id), 'nohost', or null if the relay can't be reached. */
export async function connectRelayGuest(room: string): Promise<Conn | 'nohost' | null> {
  const res = await openSocket('guest', room);
  if (!res) return null;
  if (res.first?.t === 'open' && typeof res.first.id === 'string') return new GuestConn(res.first.id, res.ws);
  res.ws.close();
  return res.first?.t === 'nohost' ? 'nohost' : null;
}
