import { createSocket, type Socket as UdpSocket } from 'node:dgram';
import { createServer, isIPv4, isIPv6, type Server, type Socket } from 'node:net';
import { TIMER_CEILING_MS } from '../timer-ceiling-ms.constant';
import { valueText } from '../value-text';
import { buildDnsResponse } from './build-dns-response';
import type { DnsQuery } from './dns-query.type';
import type { DnsQueryRecord } from './dns-query-record.type';
import { DNS_RCODE } from './dns-rcode.constant';
import { DNS_RECORD_TYPE } from './dns-record-type.constant';
import { dnsServerAddress } from './dns-server-address';
import type { FakeDnsServerOptions } from './fake-dns-server-options.type';
import { parseDnsQuery } from './parse-dns-query';

/**
 * A local DNS server for specs (UDP and TCP on one port): it returns the given
 * addresses, stays silent (`silence()`), answers with a delay (`delay(ms)`).
 *
 * For `dns.Resolver` (c-ares): `resolver.setServers([server.address])`.
 * `dns.lookup` (getaddrinfo) reads only `/etc/resolv.conf`, and a port cannot be
 * set there — for it the server is started on 127.0.0.1:53 inside a container
 * to which `dockerDnsArgs()` pointed this address.
 *
 * Silence means a query is accepted and forgotten: like a network losing packets, not a server
 * answering with a refusal. Queries are counted during silence too: `waitForQueries(n)` is
 * the event "a query arrived and was left without an answer" for assertions without clocks.
 */
export class FakeDnsServer implements AsyncDisposable {
  private _records = new Map<string, readonly string[]>();
  private readonly _silent = new Set<'udp' | 'tcp'>();
  private readonly _errors: Error[] = [];
  private _delayMs = 0;
  private readonly _log: DnsQueryRecord[] = [];
  private readonly _waiters = new Set<{ count: number; resolve(): void; reject(error: Error): void }>();
  private readonly _timers = new Set<NodeJS.Timeout>();
  private readonly _connections = new Map<Socket, Promise<void>>();
  private _closing: Promise<void> | undefined;

  private constructor(
    private readonly _udp: UdpSocket,
    private readonly _tcp: Server,
    private readonly _ttlSeconds: number,
  ) {}

  /** The ceiling of a record TTL: 2³¹−1 s (RFC 2181 §8). */
  public static readonly MAX_TTL_SECONDS = 2_147_483_647;

  public static async start(options: FakeDnsServerOptions = {}): Promise<FakeDnsServer> {
    const host = options.host ?? '127.0.0.1';
    if (typeof host !== 'string' || (!isIPv4(host) && !isIPv6(host))) {
      throw new TypeError(`the DNS server listens on an IP address, got ${valueText(host)}`);
    }
    const ttl = options.ttlSeconds ?? 0;
    // Resolvers treat more than 2³¹−1 as zero (RFC 2181 §8), and more than 2³²−1 does not fit into the answer
    // field: ERR_OUT_OF_RANGE would already fail on a query, inside the socket handler.
    if (!Number.isSafeInteger(ttl) || ttl < 0 || ttl > FakeDnsServer.MAX_TTL_SECONDS) {
      throw new RangeError(
        `TTL must be an integer from 0 to ${FakeDnsServer.MAX_TTL_SECONDS} seconds (TTL is a non-negative integer), got ${valueText(ttl)}`,
      );
    }
    const requested = options.port ?? 0;
    // A free port is chosen by UDP; TCP on the same number may turn out to be taken —
    // then another number. A given port is not iterated: if it is taken — a refusal.
    for (let attempt = 0; ; attempt += 1) {
      const udp = createSocket(isIPv4(host) ? 'udp4' : 'udp6');
      try {
        await new Promise<void>((resolve, reject) => {
          udp.once('error', reject);
          udp.bind(requested, host, () => {
            udp.off('error', reject);
            resolve();
          });
        });
      } catch (error) {
        // The socket is created but not bound: without close it stays an open descriptor.
        udp.close();
        throw error;
      }
      const tcp = createServer();
      try {
        await new Promise<void>((resolve, reject) => {
          tcp.once('error', reject);
          tcp.listen(udp.address().port, host, () => {
            tcp.off('error', reject);
            resolve();
          });
        });
      } catch (error) {
        await new Promise<void>((resolve) => udp.close(() => resolve()));
        if (requested !== 0 || attempt >= 20 || (error as NodeJS.ErrnoException).code !== 'EADDRINUSE') {
          throw error;
        }
        continue;
      }
      const server = new FakeDnsServer(udp, tcp, ttl);
      server.answer(options.records ?? {});
      // Permanent error listeners: an error sending an answer or of a socket does not crash the spec process, but is visible in errors().
      udp.on('error', (error: Error) => server._errors.push(error));
      tcp.on('error', (error: Error) => server._errors.push(error));
      udp.on('message', (message, peer) =>
        server._handle(message, 'udp', (reply) =>
          udp.send(reply, peer.port, peer.address, (error) => {
            if (error !== null) {
              server._errors.push(error);
            }
          }),
        ),
      );
      tcp.on('connection', (socket) => server._serveTcp(socket));
      return server;
    }
  }

  public get host(): string {
    return this._udp.address().address;
  }

  public get port(): number {
    return this._udp.address().port;
  }

  /** `host:port` (IPv6 — in brackets) — for `Resolver.setServers`. */
  public get address(): string {
    return dnsServerAddress(this.host, this.port);
  }

  /** Replace the records. The name is case-insensitive and without the trailing dot; addresses are checked right away. */
  public answer(records: Readonly<Record<string, readonly string[]>>): void {
    const next = new Map<string, readonly string[]>();
    for (const [name, addresses] of Object.entries(records)) {
      for (const address of addresses) {
        if (!isIPv4(address) && !isIPv6(address)) {
          throw new TypeError(`not an IPv4/IPv6 address for ${name}: ${address}`);
        }
      }
      next.set(name.toLowerCase().replace(/\.$/, ''), [...addresses]);
    }
    this._records = next;
  }

  /**
   * Accept queries and do not answer (until `respond()`); `transport` — be silent
   * only over UDP or only over TCP (for example: UDP is silent, and a retry over TCP
   * gets an answer). Already deferred answers go out.
   */
  public silence(transport?: 'udp' | 'tcp'): void {
    if (transport !== undefined && transport !== 'udp' && transport !== 'tcp') {
      // 'UDP' or a typo silently did nothing — and the spec would consider the server silent.
      throw new TypeError(`the transport must be 'udp' or 'tcp', got ${JSON.stringify(transport)}`);
    }
    for (const each of transport === undefined ? (['udp', 'tcp'] as const) : [transport]) {
      this._silent.add(each);
    }
  }

  /** Errors of the server sockets (sending an answer, a client socket): visible, but they do not crash the spec process. */
  public errors(): readonly Error[] {
    return Object.freeze([...this._errors]);
  }

  /**
   * Answer with a delay of `ms` (0 — right away). The delay is taken at the moment of the query.
   * No more than 2³¹−1 ms: above that `setTimeout` silently sets 1 ms, and "very
   * long" would become "right away"; "never" is `silence()`.
   */
  public delay(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0 || ms > TIMER_CEILING_MS) {
      throw new RangeError(
        `the delay must be a number of ms from 0 to ${TIMER_CEILING_MS} (the Node timer ceiling; "never" is silence()), got ${valueText(ms)}`,
      );
    }
    this._delayMs = ms;
  }

  /** Answer right away again: remove the silence and the delay. Queries that arrived during the silence stay unanswered. */
  public respond(): void {
    this._silent.clear();
    this._delayMs = 0;
  }

  /** Queries that reached the server, in order of arrival. */
  public queries(): readonly DnsQueryRecord[] {
    return Object.freeze([...this._log]);
  }

  /** Resolves when no fewer than `count` queries have reached the server since the start. */
  public waitForQueries(count: number): Promise<void> {
    if (!Number.isSafeInteger(count) || count < 1) {
      return Promise.reject(
        new RangeError(`the number of queries must be an integer no less than 1, got ${valueText(count)}`),
      );
    }
    if (this._log.length >= count) {
      return Promise.resolve();
    }
    if (this._closing !== undefined) {
      return Promise.reject(new Error('the DNS server is closed'));
    }
    return new Promise<void>((resolve, reject) => this._waiters.add({ count, resolve, reject }));
  }

  /** Close UDP, TCP, connections and deferred answers; those waiting in `waitForQueries` get a refusal. */
  public close(): Promise<void> {
    this._closing ??= (async () => {
      for (const timer of this._timers) {
        clearTimeout(timer);
      }
      this._timers.clear();
      for (const waiter of this._waiters) {
        waiter.reject(new Error('the DNS server is closed'));
      }
      this._waiters.clear();
      const udpClosed = new Promise<void>((resolve) => this._udp.close(() => resolve()));
      const tcpClosed = new Promise<void>((resolve) => this._tcp.close(() => resolve()));
      for (const socket of this._connections.keys()) {
        socket.destroy();
      }
      await Promise.all([udpClosed, tcpClosed, ...this._connections.values()]);
    })();
    return this._closing;
  }

  public [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }

  private _handle(message: Buffer, transport: 'udp' | 'tcp', reply: (response: Buffer) => void): void {
    const query = parseDnsQuery(message);
    if (query === undefined) {
      return;
    }
    this._log.push({ name: query.name, type: query.type, transport });
    for (const waiter of this._waiters) {
      if (this._log.length >= waiter.count) {
        this._waiters.delete(waiter);
        waiter.resolve();
      }
    }
    if (this._silent.has(transport)) {
      return;
    }
    const response = this._respond(query, transport);
    // An answer always goes by a timer (0 — the next turn): a delay and its absence have one path, and close removes both.
    const timer = setTimeout(() => {
      this._timers.delete(timer);
      reply(response);
    }, this._delayMs);
    this._timers.add(timer);
  }

  private _respond(query: DnsQuery, transport: 'udp' | 'tcp'): Buffer {
    const rcode =
      query.opcode !== 0
        ? DNS_RCODE.notImp
        : query.questions !== 1
          ? DNS_RCODE.formErr
          : query.qclass !== 1
            ? DNS_RCODE.refused
            : this._records.has(query.name)
              ? DNS_RCODE.noError
              : DNS_RCODE.nxDomain;
    const addresses = rcode === DNS_RCODE.noError ? (this._records.get(query.name) ?? []) : [];
    const family =
      query.type === DNS_RECORD_TYPE.A ? isIPv4 : query.type === DNS_RECORD_TYPE.AAAA ? isIPv6 : () => false;
    const answers = addresses
      .filter((address) => family(address))
      .map((address) => ({ type: query.type, address }));
    const full = buildDnsResponse(query, rcode, answers, this._ttlSeconds);
    // Over UDP an answer larger than the client will accept (512 or the size from EDNS0) — the TC bit without records: the client retries over TCP.
    return transport === 'udp' && full.length > query.udpSize
      ? buildDnsResponse(query, rcode, answers, this._ttlSeconds, { truncated: true })
      : full;
  }

  private _serveTcp(socket: Socket): void {
    socket.on('error', (error: Error) => this._errors.push(error));
    this._connections.set(
      socket,
      new Promise<void>((resolve) =>
        socket.once('close', () => {
          this._connections.delete(socket);
          resolve();
        }),
      ),
    );
    let pending = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 2) {
        const length = pending.readUInt16BE(0);
        if (pending.length < 2 + length) {
          break;
        }
        const message = pending.subarray(2, 2 + length);
        pending = pending.subarray(2 + length);
        this._handle(message, 'tcp', (response) => {
          // The client may have left before the answer: a write into a closed socket is 'error', and it is silenced above.
          const prefix = Buffer.alloc(2);
          prefix.writeUInt16BE(response.length, 0);
          socket.write(Buffer.concat([prefix, response]));
        });
      }
    });
  }
}
