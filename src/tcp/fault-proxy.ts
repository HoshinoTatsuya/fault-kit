import { connect, createServer, type Server, type Socket } from 'node:net';
import { TIMER_CEILING_MS } from '../timer-ceiling-ms.constant';
import { valueText } from '../value-text';
import { DROP_MODE } from './drop-mode.constant';
import type { DropMode } from './drop-mode.type';
import type { FaultProxyOptions } from './fault-proxy-options.type';
import type { FaultProxyStats } from './fault-proxy-stats.type';
import { ProxyDirection } from './proxy-direction';
import type { ProxyState } from './proxy-state.type';

/**
 * A TCP proxy with controlled failures — for specs that check client behaviour
 * when the network behaves neither as "works" nor as "broke":
 *
 * - `freeze()` — nothing goes in either direction: no bytes, no FIN, no RST,
 *   no new connection to the target, client sockets stay open. This is what packet loss,
 *   a hung node, a routing black hole look like: a command goes out and gets
 *   neither a reply nor an error. `thaw()` releases what accumulated, in the original order;
 * - `drop()` — break the current connections (RST or FIN), new ones are accepted;
 * - `latency(ms)` — a delay of each event in both directions (closing too),
 *   the order is kept;
 * - `blackholeNew()` — new connections are accepted and not served: TCP is
 *   established, there is never a protocol reply.
 *
 * What it is NOT. A frozen proxy is a process on the same machine: the kernel
 * acknowledges (ACK) what the client sent, so TCP keepalive and
 * client retransmissions do not detect the freeze, unlike real
 * packet loss. A spec "keepalive detects a dead node" on this proxy
 * goes red on a correct client. `blackholeNew()` does not lose the SYN: the connection
 * is established, the client's TCP connect timeout is not checked — only
 * the wait for the first protocol reply. Bytes already handed to the kernel before `freeze()`
 * (socket buffers, on loopback hundreds of KB) do reach the recipient: the proxy
 * stops only what it has not handed over yet.
 */
export class FaultProxy implements AsyncDisposable {
  private readonly _state: ProxyState = { frozen: false, latencyMs: 0 };
  private readonly _sockets = new Map<Socket, Promise<void>>();
  private readonly _clients = new Set<Socket>();
  private readonly _waiting = new Set<Socket>();
  private readonly _directions = new Map<ProxyDirection, 'toUpstream' | 'toClient'>();
  private _blackhole = false;
  private _accepted = 0;
  private _blackholed = 0;
  private _bytesToUpstream = 0;
  private _bytesToClient = 0;
  private _closing: Promise<void> | undefined;

  private constructor(
    private readonly _target: { readonly host: string; readonly port: number },
    private readonly _server: Server,
  ) {}

  /** Start a proxy to `host:port`; it listens on `listenHost:listenPort` (a free 127.0.0.1 port by default). */
  public static async start(options: FaultProxyOptions): Promise<FaultProxy> {
    // allowHalfOpen: the client's FIN is an event of its direction, not a close of the pair;
    // pauseOnConnect: the client's bytes wait in the kernel until the proxy has decided where to carry them.
    if (typeof options.host !== 'string' || options.host === '') {
      throw new TypeError('the target address must be a non-empty string');
    }
    for (const [name, value, min] of [
      ['port', options.port, 1],
      ['listenPort', options.listenPort ?? 0, 0],
    ] as const) {
      if (!Number.isSafeInteger(value) || value < min || value > 65_535) {
        throw new RangeError(`${name} must be an integer ${min}..65535, got ${valueText(value)}`);
      }
    }
    const server = createServer({ allowHalfOpen: true, pauseOnConnect: true });
    const proxy = new FaultProxy({ host: options.host, port: options.port }, server);
    server.on('connection', (client) => proxy._accept(client));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(options.listenPort ?? 0, options.listenHost ?? '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    return proxy;
  }

  /** The address the proxy listens on. */
  public get host(): string {
    return this._address().address;
  }

  public get port(): number {
    return this._address().port;
  }

  /**
   * Stop transmitting in both directions: data, FIN and RST wait in queues,
   * connections accepted under the freeze are not connected to the target. Client sockets
   * stay open.
   */
  public freeze(): void {
    this._state.frozen = true;
    // Sources are paused right away, not with the next chunk: in a frozen network the sender hits the TCP window.
    for (const direction of this._directions.keys()) {
      direction.pump();
    }
  }

  /** Resume transmission: what accumulated during the freeze goes out in the original order, the waiting ones connect to the target. */
  public thaw(): void {
    this._state.frozen = false;
    for (const client of this._waiting) {
      this._waiting.delete(client);
      this._connectUpstream(client);
    }
    for (const direction of this._directions.keys()) {
      direction.pump();
    }
  }

  /**
   * Break all current connections (both client ones and those to the target); new ones
   * are accepted as usual. `reset` — RST; `close` — FIN: what the proxy has not read
   * is read out and discarded (the kernel turns closing a socket with unread
   * bytes into RST), the socket is closed when the peer side
   * closes. Queues are not transmitted. Returns how many client
   * connections were broken.
   */
  public drop(mode: DropMode = DROP_MODE.reset): number {
    if (mode !== DROP_MODE.reset && mode !== DROP_MODE.close) {
      throw new RangeError(`unknown break mode: ${valueText(mode)}`);
    }
    const dropped = this._clients.size;
    for (const direction of this._directions.keys()) {
      direction.dispose();
    }
    this._directions.clear();
    this._waiting.clear();
    for (const socket of this._sockets.keys()) {
      if (socket.destroyed) {
        continue;
      }
      if (socket.connecting) {
        socket.destroy();
      } else if (mode === DROP_MODE.reset) {
        socket.resetAndDestroy();
      } else {
        socket.on('data', () => undefined);
        socket.resume();
        socket.end();
      }
    }
    return dropped;
  }

  /**
   * A delay of each event in both directions, ms; 0 — no delay. It applies to
   * what has already accumulated too. No more than 2³¹−1 ms: above that `setTimeout` silently sets
   * 1 ms and would re-arm the timer endlessly; "never" is `freeze()`.
   */
  public latency(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0 || ms > TIMER_CEILING_MS) {
      throw new RangeError(
        `the delay must be a number of ms from 0 to ${TIMER_CEILING_MS} (the Node timer ceiling; "never" is freeze()), got ${valueText(ms)}`,
      );
    }
    this._state.latencyMs = ms;
    for (const direction of this._directions.keys()) {
      direction.pump();
    }
  }

  /**
   * Accept new connections and do not serve them (`false` — serve again).
   * "New" means accepted by the proxy AFTER the call: the client sees 'connect' before
   * the proxy has accepted the connection, so a connection the client has just opened
   * may also turn out to be swallowed. Already swallowed ones stay
   * swallowed until `drop()` or `close()`.
   */
  public blackholeNew(enabled = true): void {
    if (typeof enabled !== 'boolean') {
      throw new TypeError(`blackholeNew must be true or false, got ${valueText(enabled)}`);
    }
    this._blackhole = enabled;
  }

  public stats(): FaultProxyStats {
    let queuedToUpstream = 0;
    let queuedToClient = 0;
    for (const [direction, role] of this._directions) {
      if (role === 'toUpstream') {
        queuedToUpstream += direction.queuedBytes;
      } else {
        queuedToClient += direction.queuedBytes;
      }
    }
    return Object.freeze({
      accepted: this._accepted,
      active: this._clients.size,
      blackholed: this._blackholed,
      bytesToUpstream: this._bytesToUpstream,
      bytesToClient: this._bytesToClient,
      queuedToUpstream,
      queuedToClient,
    });
  }

  /** Stop listening, close all connections and timers; resolves when everything is closed. */
  public close(): Promise<void> {
    this._closing ??= (async () => {
      const listening = new Promise<void>((resolve) => this._server.close(() => resolve()));
      for (const direction of this._directions.keys()) {
        direction.dispose();
      }
      this._waiting.clear();
      for (const socket of this._sockets.keys()) {
        socket.destroy();
      }
      await Promise.all([listening, ...this._sockets.values()]);
    })();
    return this._closing;
  }

  public [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }

  private _accept(client: Socket): void {
    this._accepted += 1;
    this._track(client);
    this._clients.add(client);
    client.once('close', () => {
      this._clients.delete(client);
      this._waiting.delete(client);
    });
    if (this._blackhole || this._closing !== undefined) {
      this._blackholed += 1;
      return;
    }
    if (this._state.frozen) {
      // In a frozen network the SYN would not reach the target: connecting happens after thaw().
      this._waiting.add(client);
      return;
    }
    this._connectUpstream(client);
  }

  private _connectUpstream(client: Socket): void {
    const upstream = connect({ host: this._target.host, port: this._target.port, allowHalfOpen: true });
    this._track(upstream);
    const toUpstream = new ProxyDirection(client, upstream, this._state, (bytes) => {
      this._bytesToUpstream += bytes;
    });
    const toClient = new ProxyDirection(upstream, client, this._state, (bytes) => {
      this._bytesToClient += bytes;
    });
    this._directions.set(toUpstream, 'toUpstream');
    this._directions.set(toClient, 'toClient');
    toUpstream.pump();
    toClient.pump();
    // A side closed entirely — the other one has no peer any more: close it once everything
    // queued for it has been delivered (otherwise the connection to the target would hang until the target closes it itself).
    const closeWhenDelivered = (socket: Socket, direction: ProxyDirection) => () =>
      direction.afterFinal(() => {
        if (!socket.destroyed) {
          socket.destroySoon();
        }
      });
    client.once('close', closeWhenDelivered(upstream, toUpstream));
    upstream.once('close', closeWhenDelivered(client, toClient));
    const forget = (): void => {
      if (client.destroyed && upstream.destroyed) {
        this._directions.delete(toUpstream);
        this._directions.delete(toClient);
      }
    };
    client.once('close', forget);
    upstream.once('close', forget);
  }

  private _track(socket: Socket): void {
    socket.on('error', () => undefined);
    this._sockets.set(
      socket,
      new Promise<void>((resolve) =>
        socket.once('close', () => {
          this._sockets.delete(socket);
          resolve();
        }),
      ),
    );
  }

  private _address(): { address: string; port: number } {
    const address = this._server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('the proxy is not listening on a TCP port');
    }
    return address;
  }
}
