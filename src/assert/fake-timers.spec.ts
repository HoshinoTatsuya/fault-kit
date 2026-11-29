import { connect, createServer } from 'node:net';

import { expectPendingThrough } from './expect-pending-through';
import { expectSettlesBefore } from './expect-settles-before';
import { FaultAssertionError } from './fault-assertion.error';
import { nextTurn } from './next-turn';
import { turnsDuring } from './turns-during';

/**
 * Under jest fake timers (`jest.useFakeTimers()`) the global
 * `setImmediate`, `nextTick` and `queueMicrotask` are substituted and do not fire without
 * `jest.advanceTimersByTime`. The package's turns go by the
 * real event loop (`setImmediate` of the `node:timers` module, `nextTick` of
 * the real process): the assertions work instead of hanging until the test timeout.
 * The ceiling of each check is 5 s: previously they hung.
 */
describe.each([
  ['modern', { legacyFakeTimers: false }],
  ['legacy', { legacyFakeTimers: true }],
])('jest fake timers: %s', (_name, config) => {
  beforeEach(() => {
    jest.useFakeTimers(config);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('nextTurn and a window of turns do not hang', async () => {
    await nextTurn();
    await expect(expectPendingThrough(new Promise(() => undefined), { turns: 5 })).resolves.toBeUndefined();
    await expect(expectSettlesBefore(new Promise(() => undefined), { turns: 5 })).rejects.toThrow(
      FaultAssertionError,
    );
    expect(await expectSettlesBefore(Promise.resolve('right away'), { turns: 5 })).toBe('right away');
  }, 5000);

  it('an event window: the "zero-length window" check and I/O work', async () => {
    await expect(expectPendingThrough(new Promise(() => undefined), Promise.resolve())).rejects.toThrow(
      'a zero-length window',
    );
    const server = createServer((socket) => socket.pipe(socket));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('no port');
    }
    const socket = connect(address.port, '127.0.0.1');
    try {
      await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
      const echo = new Promise<void>((resolve) => {
        socket.once('data', () => resolve());
        socket.write('.');
      });
      await expect(expectPendingThrough(new Promise(() => undefined), echo)).resolves.toBeUndefined();
    } finally {
      socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 5000);

  it('turnsDuring counts turns', async () => {
    const report = await turnsDuring(async () => {
      await nextTurn();
      await nextTurn();
    });
    expect(report.turns).toBe(3);
  }, 5000);
});
