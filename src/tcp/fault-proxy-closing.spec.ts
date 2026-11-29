import { createServer, type Server, type Socket } from 'node:net';

import { expectPendingThrough } from '../assert/expect-pending-through';
import { expectSettlesBefore } from '../assert/expect-settles-before';
import { startEchoServer } from '../testing/echo-server';
import { loggedClient } from '../testing/logged-client';
import { roundTrips } from '../testing/round-trips';
import { settledResources } from '../testing/settled-resources';
import { DROP_MODE } from './drop-mode.constant';
import { FaultProxy } from './fault-proxy';

/**
 * A target the spec controls: the server-side sockets are visible (`sockets`),
 * `accepted` — how many connections arrived. `onSocket` — the behaviour for each.
 */
const startTarget = async (
  onSocket: (socket: Socket) => void = () => undefined,
): Promise<{ port: number; sockets: Socket[]; accepted(): number; close(): Promise<void> }> => {
  const sockets: Socket[] = [];
  const server: Server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.push(socket);
    socket.on('error', () => undefined);
    onSocket(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('the target has no port');
  }
  return {
    port: address.port,
    sockets,
    accepted: () => sockets.length,
    close: async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};

/** A port on which definitely nobody listens. */
const deadPort = async (): Promise<number> => {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === 'string') {
    throw new Error('no port');
  }
  return address.port;
};

describe('FaultProxy: closing a side is an event in the direction queue', () => {
  let echo: Awaited<ReturnType<typeof startEchoServer>>;
  const cleanup: Array<() => Promise<void> | void> = [];

  beforeEach(async () => {
    echo = await startEchoServer();
  });

  afterEach(async () => {
    for (const step of cleanup.splice(0).reverse()) {
      await step();
    }
    await echo.close();
  });

  const target = async (onSocket?: (socket: Socket) => void) => {
    const started = await startTarget(onSocket);
    cleanup.push(() => started.close());
    return started;
  };

  const proxyTo = async (port: number): Promise<FaultProxy> => {
    const proxy = await FaultProxy.start({ host: '127.0.0.1', port });
    cleanup.push(() => proxy.close());
    return proxy;
  };

  const open = async (port: number, allowHalfOpen = false) => {
    const client = await loggedClient(port, { allowHalfOpen });
    cleanup.push(() => {
      client.socket.destroy();
    });
    return client;
  };

  /** A target "request + FIN, reply + FIN" (HTTP/1.0, nc): it answers after the client's FIN and closes. */
  const replyOnFin = (size: number) => (socket: Socket) => {
    socket.on('data', () => undefined);
    socket.on('end', () => socket.end(Buffer.alloc(size, 0x61)));
  };

  it.each([0, 50])(
    'the target answered and closed the connection (delay %i ms): the client gets the WHOLE answer, then FIN',
    async (latencyMs) => {
      const server = await target(replyOnFin(16));
      const proxy = await proxyTo(server.port);
      proxy.latency(latencyMs);
      const client = await open(proxy.port, true);
      client.socket.end('request');
      await client.closed;
      expect({ got: client.received().length, events: client.events }).toEqual({
        got: 16,
        events: ['end', 'close'],
      });
    },
  );

  it('the target answered and broke the connection (RST) under a delay: first the answer, then ECONNRESET', async () => {
    const server = await target((socket) =>
      socket.once('data', () => {
        socket.write('reply', () => socket.resetAndDestroy());
      }),
    );
    const proxy = await proxyTo(server.port);
    proxy.latency(30);
    const client = await open(proxy.port);
    client.socket.write('q');
    await client.closed;
    expect({ got: client.received(), events: client.events }).toEqual({
      got: 'reply',
      events: ['error:ECONNRESET', 'close'],
    });
  });

  it("half-close: the client's FIN reaches the target, the answer after it reaches the client", async () => {
    const server = await target(replyOnFin(3));
    const proxy = await proxyTo(server.port);
    const client = await open(proxy.port, true);
    client.socket.end('q');
    expect(await client.receive(3)).toBe('aaa');
    await client.closed;
    expect(client.events).toEqual(['end', 'close']);
  });

  it("half-close from the target side: after its FIN the client's data still reaches the target", async () => {
    const received: string[] = [];
    const server = await target((socket) => {
      socket.on('data', (chunk: Buffer) => received.push(chunk.toString()));
      socket.end('bye');
    });
    const proxy = await proxyTo(server.port);
    const client = await open(proxy.port, true);
    expect(await client.receive(3)).toBe('bye');
    await roundTrips(3, echo.roundTrip);
    expect(client.events).toEqual(['end']);
    const arrived = new Promise<void>((resolve) => server.sockets[0]?.once('end', () => resolve()));
    client.socket.end('late');
    await arrived;
    expect(received.join('')).toBe('late');
  });

  it("freeze: the target's RST does not reach the client while the server answers directly 20 times; thaw — it does", async () => {
    const server = await target((socket) => socket.pipe(socket));
    const proxy = await proxyTo(server.port);
    const client = await open(proxy.port);
    client.socket.write('x');
    await client.receive(1);
    proxy.freeze();
    server.sockets[0]?.resetAndDestroy();
    await expectPendingThrough(client.closed, roundTrips(20, echo.roundTrip), 'RST under a freeze');
    expect(client.events).toEqual([]);
    proxy.thaw();
    await client.closed;
    expect(client.events).toEqual(['error:ECONNRESET', 'close']);
  });

  it("freeze: the target's FIN with data waits in the queue; thaw — the data, then FIN", async () => {
    const server = await target((socket) => socket.pipe(socket));
    const proxy = await proxyTo(server.port);
    const client = await open(proxy.port);
    client.socket.write('x');
    await client.receive(1);
    proxy.freeze();
    server.sockets[0]?.end('bye');
    await expectPendingThrough(client.receive(4), roundTrips(20, echo.roundTrip), 'data under a freeze');
    expect(client.events).toEqual([]);
    proxy.thaw();
    await client.closed;
    expect({ got: client.received(), events: client.events }).toEqual({
      got: 'xbye',
      events: ['end', 'close'],
    });
  });

  it('freeze: a connection accepted under a freeze does not connect to the target; thaw — it connects, the data arrives', async () => {
    const server = await target((socket) => socket.pipe(socket));
    const proxy = await proxyTo(server.port);
    proxy.freeze();
    const client = await open(proxy.port);
    client.socket.write('early');
    await expectPendingThrough(client.receive(5), roundTrips(20, echo.roundTrip), 'echo under a freeze');
    expect({ accepted: server.accepted(), events: client.events }).toEqual({ accepted: 0, events: [] });
    proxy.thaw();
    expect(await client.receive(5)).toBe('early');
    expect(server.accepted()).toBe(1);
  });

  it('freeze: the target is unavailable — the client sees nothing; thaw — ECONNRESET', async () => {
    const proxy = await proxyTo(await deadPort());
    proxy.freeze();
    const client = await open(proxy.port);
    client.socket.write('hello');
    await expectPendingThrough(
      client.closed,
      roundTrips(20, echo.roundTrip),
      'an unavailable target under a freeze',
    );
    expect(client.events).toEqual([]);
    proxy.thaw();
    await client.closed;
    expect(client.events).toEqual(['error:ECONNRESET', 'close']);
  });

  it('the target is unavailable without a freeze — ECONNRESET right away', async () => {
    const proxy = await proxyTo(await deadPort());
    const client = await open(proxy.port);
    await client.closed;
    expect(client.events).toEqual(['error:ECONNRESET', 'close']);
  });

  /** Bytes written into a socket not yet connected to the target are not transmitted to the target: the counter is by the fact of the write. */
  it("the target is unavailable: the client's bytes written before the connection failure do not count as transmitted to the target", async () => {
    const proxy = await proxyTo(await deadPort());
    const client = await open(proxy.port);
    client.socket.write(Buffer.alloc(1000, 7));
    await client.closed;
    expect(proxy.stats()).toMatchObject({ bytesToUpstream: 0, queuedToUpstream: 0 });
  });

  it.each(['ordinary', 'accepted under a freeze', 'swallowed by blackholeNew'])(
    "drop('close') — FIN, even if the client managed to write something unread (%s)",
    async (variant) => {
      const server = await target((socket) => socket.on('data', () => undefined));
      const proxy = await proxyTo(server.port);
      if (variant === 'accepted under a freeze') {
        proxy.freeze();
      }
      if (variant === 'swallowed by blackholeNew') {
        proxy.blackholeNew();
      }
      const client = await open(proxy.port);
      client.socket.write('payload-not-read-by-proxy');
      await roundTrips(5, echo.roundTrip);
      expect(proxy.drop(DROP_MODE.close)).toBe(1);
      await client.closed;
      expect(client.events).toEqual(['end', 'close']);
    },
  );

  it("drop('reset') of a connection accepted under a freeze — ECONNRESET", async () => {
    const server = await target();
    const proxy = await proxyTo(server.port);
    proxy.freeze();
    const client = await open(proxy.port);
    await roundTrips(3, echo.roundTrip);
    expect(proxy.drop()).toBe(1);
    await client.closed;
    expect(client.events).toEqual(['error:ECONNRESET', 'close']);
    proxy.thaw();
    expect(server.accepted()).toBe(0);
  });

  it('the proxy listens on the given port; 127.0.0.1 by default; after close there is no address', async () => {
    const port = await deadPort();
    const proxy = await FaultProxy.start({ host: '127.0.0.1', port: echo.port, listenPort: port });
    expect({ host: proxy.host, port: proxy.port }).toEqual({ host: '127.0.0.1', port });
    await proxy.close();
    expect(() => proxy.port).toThrow('the proxy is not listening on a TCP port');
  });

  it('a taken port — a start refusal without hanging resources', async () => {
    const busy = await FaultProxy.start({ host: '127.0.0.1', port: echo.port });
    cleanup.push(() => busy.close());
    const baseline = await settledResources();
    await expect(
      FaultProxy.start({ host: '127.0.0.1', port: echo.port, listenPort: busy.port }),
    ).rejects.toMatchObject({ code: 'EADDRINUSE' });
    expect(await settledResources()).toEqual(baseline);
  });

  it('invalid address and ports — a start refusal, not a failure on the first connection', async () => {
    await expect(FaultProxy.start({ host: '', port: echo.port })).rejects.toThrow(
      'the target address must be a non-empty string',
    );
    for (const port of [0, 70_000, 1.5]) {
      await expect(FaultProxy.start({ host: '127.0.0.1', port })).rejects.toThrow(
        `port must be an integer 1..65535, got ${port}`,
      );
    }
    await expect(FaultProxy.start({ host: '127.0.0.1', port: echo.port, listenPort: -1 })).rejects.toThrow(
      'listenPort must be an integer 0..65535',
    );
  });

  it('freeze pauses the sources right away: what the client wrote under a freeze is not read by the proxy', async () => {
    const server = await target((socket) => socket.on('data', () => undefined));
    const proxy = await proxyTo(server.port);
    const client = await open(proxy.port);
    client.socket.write('x');
    await roundTrips(5, echo.roundTrip);
    proxy.freeze();
    client.socket.write(Buffer.alloc(4 << 20));
    await roundTrips(20, echo.roundTrip);
    expect(proxy.stats()).toMatchObject({ bytesToUpstream: 1, queuedToUpstream: 0 });
  });

  it('queue counters: under a delay — the waiting bytes, after it — zero', async () => {
    const proxy = await proxyTo(echo.port);
    const client = await open(proxy.port);
    proxy.latency(60_000);
    client.socket.write('12345');
    await roundTrips(5, echo.roundTrip);
    expect(proxy.stats()).toMatchObject({ queuedToUpstream: 5, queuedToClient: 0 });
    proxy.latency(0);
    expect(await client.receive(5)).toBe('12345');
    expect(proxy.stats()).toMatchObject({ queuedToUpstream: 0, queuedToClient: 0 });
  });

  it('the client first half-closed, then left completely — the proxy closes its connection to the target, although the target ignores FIN', async () => {
    let targetClosed: Promise<void> = new Promise(() => undefined);
    const server = await target((socket) => {
      targetClosed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
      // The target holds a half-open connection: it does not close on the client's FIN.
      socket.on('data', () => undefined);
    });
    const proxy = await proxyTo(server.port);
    const client = await open(proxy.port, true);
    client.socket.end('q');
    await roundTrips(5, echo.roundTrip);
    client.socket.resetAndDestroy();
    await client.closed;
    // The target's answer runs into the departed client: the proxy learns about it from a write error.
    server.sockets[0]?.write('reply');
    for (let turn = 0; turn < 200 && proxy.stats().active > 0; turn += 1) {
      await echo.roundTrip();
    }
    expect(proxy.stats().active).toBe(0);
    // The proxy's connection to the target is closed: the target's write gets RST, the next one EPIPE, and its socket closes.
    // Without the close both writes would go into the proxy's live socket.
    server.sockets[0]?.write('again');
    await roundTrips(5, echo.roundTrip);
    server.sockets[0]?.write('again and again');
    await expectSettlesBefore(
      targetClosed,
      roundTrips(200, echo.roundTrip),
      'closing the connection to the target',
    );
  });

  it("drop('close'): the proxy reads out what is unread — the proxy socket closes when the client has closed", async () => {
    const server = await target((socket) => socket.on('data', () => undefined));
    const proxy = await proxyTo(server.port);
    proxy.freeze();
    const client = await open(proxy.port);
    // Accepted under a freeze: the proxy socket does not read, the client's bytes lie unread in the kernel.
    client.socket.write('payload-not-read-by-proxy');
    await roundTrips(5, echo.roundTrip);
    expect(proxy.drop(DROP_MODE.close)).toBe(1);
    await client.closed;
    expect(client.events).toEqual(['end', 'close']);
    // Without reading out, a paused proxy socket would not see the client's FIN and would hang open.
    for (let turn = 0; turn < 200 && proxy.stats().active > 0; turn += 1) {
      await echo.roundTrip();
    }
    expect(proxy.stats().active).toBe(0);
  });

  it('close: resolves when the proxy sockets are CLOSED (the close event), not only started closing', async () => {
    // The target and the client are paused (they do not read): they do not notice the proxy's FIN/RST, their sockets stay open, and
    // the difference of the open resource counters is exactly the proxy sockets.
    const paused: Socket[] = [];
    const server = await target((socket) => {
      socket.pause();
      paused.push(socket);
    });
    const proxy = await FaultProxy.start({ host: '127.0.0.1', port: server.port });
    const client = await open(proxy.port);
    client.socket.write('x');
    for (let turn = 0; turn < 200 && server.accepted() === 0; turn += 1) {
      await echo.roundTrip();
    }
    client.socket.pause();
    const count = (kind: string): number =>
      process.getActiveResourcesInfo().filter((each) => each === kind).length;
    const before = count('TCPSocketWrap');
    await proxy.close();
    // Right after close, without a single turn: the client connection and the connection to the target are closed at the proxy.
    // (The listening socket closes without an event about the end of closing: the port is freed right away, the handle is in the
    // close phase of the loop; we do not count it here.)
    expect(count('TCPSocketWrap')).toBe(before - 2);
    expect(paused).toHaveLength(1);
  });

  it('close: a connection to the target still delivering its queue after the client left is closed by the time close resolves too', async () => {
    const server = await target((socket) => socket.pause());
    const proxy = await FaultProxy.start({ host: '127.0.0.1', port: server.port });
    const client = await open(proxy.port);
    client.socket.write('x');
    for (let turn = 0; turn < 200 && server.accepted() === 0; turn += 1) {
      await echo.roundTrip();
    }
    proxy.latency(60_000);
    client.socket.write('queued');
    await roundTrips(3, echo.roundTrip);
    client.socket.resetAndDestroy();
    await client.closed;
    for (let turn = 0; turn < 200 && proxy.stats().active > 0; turn += 1) {
      await echo.roundTrip();
    }
    // The proxy has no client, the connection to the target holds a queue under a delay.
    const count = (): number =>
      process.getActiveResourcesInfo().filter((each) => each === 'TCPSocketWrap').length;
    const before = count();
    await proxy.close();
    expect(count()).toBe(before - 1);
  });

  it('pauseOnConnect: the RST of a client accepted under a freeze is not seen by the proxy until thaw (a frozen network did not deliver it)', async () => {
    const server = await target();
    const proxy = await proxyTo(server.port);
    proxy.freeze();
    const client = await open(proxy.port);
    client.socket.write('x');
    await roundTrips(5, echo.roundTrip);
    expect(proxy.stats().active).toBe(1);
    client.socket.resetAndDestroy();
    await client.closed;
    await roundTrips(20, echo.roundTrip);
    // The proxy socket does not read (pauseOnConnect): the client's RST lies in the kernel, the connection is alive for the proxy.
    expect(proxy.stats().active).toBe(1);
    proxy.thaw();
    for (let turn = 0; turn < 200 && proxy.stats().active > 0; turn += 1) {
      await echo.roundTrip();
    }
    expect(proxy.stats().active).toBe(0);
  });
});
