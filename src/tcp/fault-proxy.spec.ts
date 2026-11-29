import type { Socket } from 'node:net';

import { expectPendingThrough } from '../assert/expect-pending-through';
import { startEchoServer } from '../testing/echo-server';
import { loggedClient as client } from '../testing/logged-client';
import { roundTrips } from '../testing/round-trips';
import { settledResources } from '../testing/settled-resources';
import { DROP_MODE } from './drop-mode.constant';
import { FaultProxy } from './fault-proxy';

describe('FaultProxy (an echo server behind the proxy)', () => {
  let echo: Awaited<ReturnType<typeof startEchoServer>>;
  let proxy: FaultProxy;
  const sockets: Socket[] = [];

  beforeEach(async () => {
    echo = await startEchoServer();
    proxy = await FaultProxy.start({ host: '127.0.0.1', port: echo.port });
  });

  afterEach(async () => {
    for (const socket of sockets.splice(0)) {
      socket.destroy();
    }
    await proxy.close();
    await echo.close();
  });

  const open = async () => {
    const opened = await client(proxy.port);
    sockets.push(opened.socket);
    return opened;
  };

  it('without failures — transparent; the counters count the transmitted bytes', async () => {
    const c = await open();
    c.socket.write('hello');
    expect(await c.receive(5)).toBe('hello');
    expect(proxy.stats()).toEqual({
      accepted: 1,
      active: 1,
      blackholed: 0,
      bytesToUpstream: 5,
      bytesToClient: 5,
      queuedToUpstream: 0,
      queuedToClient: 0,
    });
  });

  it('freeze: neither an answer nor an error nor a close while the server answers directly 20 times; thaw — delivers what accumulated', async () => {
    const c = await open();
    c.socket.write('a');
    await c.receive(1);
    proxy.freeze();
    const before = proxy.stats();
    c.socket.write('frozen');
    await expectPendingThrough(c.receive(7), roundTrips(20, echo.roundTrip), 'echo behind a frozen proxy');
    expect(c.events).toEqual([]);
    expect(proxy.stats()).toEqual(before);
    proxy.thaw();
    expect(await c.receive(7)).toBe('afrozen');
    expect(c.events).toEqual([]);
  });

  it('freeze also applies to connections opened during the freeze', async () => {
    proxy.freeze();
    const c = await open();
    c.socket.write('new');
    await expectPendingThrough(c.receive(3), roundTrips(20, echo.roundTrip));
    expect(proxy.stats().bytesToUpstream).toBe(0);
    proxy.thaw();
    expect(await c.receive(3)).toBe('new');
  });

  it('drop(reset): the client gets ECONNRESET; new connections work', async () => {
    const c = await open();
    c.socket.write('x');
    await c.receive(1);
    const closed = new Promise((resolve) => c.socket.once('close', resolve));
    expect(proxy.drop()).toBe(1);
    await closed;
    expect(c.events).toEqual(['error:ECONNRESET', 'close']);
    const next = await open();
    next.socket.write('again');
    expect(await next.receive(5)).toBe('again');
  });

  it('drop(close): the client gets FIN without an error', async () => {
    const c = await open();
    c.socket.write('x');
    await c.receive(1);
    const closed = new Promise((resolve) => c.socket.once('close', resolve));
    proxy.drop(DROP_MODE.close);
    await closed;
    expect(c.events).toEqual(['end', 'close']);
  });

  it('drop with an unknown mode is refused', () => {
    expect(() => proxy.drop('rst' as never)).toThrow(RangeError);
  });

  it('latency: the answer is delayed while the server answers directly 20 times; removing the delay releases what accumulated', async () => {
    const c = await open();
    proxy.latency(60_000);
    c.socket.write('slow');
    await expectPendingThrough(c.receive(4), roundTrips(20, echo.roundTrip));
    proxy.latency(0);
    expect(await c.receive(4)).toBe('slow');
  });

  it('latency: reducing the delay on the fly does not reorder chunks', async () => {
    const c = await open();
    proxy.latency(200);
    c.socket.write('first-');
    // The chunk 'first-' reached the proxy and waits in the delay queue: the echo did not arrive.
    await roundTrips(5, echo.roundTrip);
    proxy.latency(1);
    c.socket.write('second');
    expect(await c.receive(12)).toBe('first-second');
  });

  it('latency: a negative or non-numeric one is refused', () => {
    expect(() => proxy.latency(-1)).toThrow(RangeError);
    expect(() => proxy.latency(Number.NaN)).toThrow(RangeError);
  });

  it('latency above the Node timer ceiling (2³¹−1) is refused: setTimeout would set 1 ms and re-arm the timer', () => {
    expect(() => proxy.latency(2 ** 31)).toThrow('the delay must be a number of ms from 0 to 2147483647');
    expect(() => proxy.latency(2 ** 31 - 1)).not.toThrow();
    proxy.latency(0);
  });

  it('blackholeNew: a non-boolean is refused, not silently enabled swallowing', () => {
    expect(() => proxy.blackholeNew('false' as never)).toThrow('blackholeNew must be true or false');
    expect(() => proxy.blackholeNew(0 as never)).toThrow(TypeError);
  });

  it('blackholeNew: a new connection is established and not served; the old one works; turning it off — serves again', async () => {
    const old = await open();
    // The client's 'connect' comes before the proxy has accepted the connection: without an exchange
    // the old connection could have been accepted already after blackholeNew().
    old.socket.write('1');
    await old.receive(1);
    proxy.blackholeNew();
    const swallowed = await open();
    swallowed.socket.write('nobody');
    await expectPendingThrough(swallowed.receive(6), roundTrips(20, echo.roundTrip));
    expect(swallowed.events).toEqual([]);
    old.socket.write('old');
    expect(await old.receive(4)).toBe('1old');
    proxy.blackholeNew(false);
    const served = await open();
    served.socket.write('back');
    expect(await served.receive(4)).toBe('back');
    expect(proxy.stats()).toMatchObject({ accepted: 3, active: 3, blackholed: 1 });
  });

  it('close: resolves when everything is closed, including delayed (a hanging timer) and swallowed connections', async () => {
    const baseline = await settledResources(echo.whenConnections(1));
    const frozen = await FaultProxy.start({ host: '127.0.0.1', port: echo.port });
    const a = await client(frozen.port);
    a.socket.write('held');
    await a.receive(4);
    frozen.latency(60_000);
    a.socket.write('delayed');
    await roundTrips(3, echo.roundTrip);
    expect(frozen.stats()).toMatchObject({ bytesToUpstream: 4, blackholed: 0 });
    frozen.blackholeNew();
    const b = await client(frozen.port);
    expect(b.events).toEqual([]);
    // Without freeze: a freeze pumps the queue and clears the delay timer, while
    // what must be checked is exactly that close clears a HANGING delay timer.
    await roundTrips(3, echo.roundTrip);
    const closed = Promise.all([a, b].map((c) => new Promise((resolve) => c.socket.once('close', resolve))));
    await frozen.close();
    await closed;
    expect(await settledResources(echo.whenConnections(1))).toEqual(baseline);
    await expect(frozen.close()).resolves.toBeUndefined();
  });

  it('close of a frozen proxy with accumulated data — also without leftovers', async () => {
    const baseline = await settledResources(echo.whenConnections(1));
    const frozen = await FaultProxy.start({ host: '127.0.0.1', port: echo.port });
    const a = await client(frozen.port);
    frozen.freeze();
    a.socket.write('held');
    await roundTrips(3, echo.roundTrip);
    const closed = new Promise((resolve) => a.socket.once('close', resolve));
    await frozen.close();
    await closed;
    expect(await settledResources(echo.whenConnections(1))).toEqual(baseline);
  });

  it('Symbol.asyncDispose closes the proxy', async () => {
    const baseline = await settledResources(echo.whenConnections(1));
    {
      await using disposable = await FaultProxy.start({ host: '127.0.0.1', port: echo.port });
      const c = await client(disposable.port);
      c.socket.write('z');
      await c.receive(1);
      const closed = new Promise((resolve) => c.socket.once('close', resolve));
      c.socket.destroy();
      await closed;
    }
    expect(await settledResources(echo.whenConnections(1))).toEqual(baseline);
  });
});
