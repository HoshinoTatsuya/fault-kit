import { connect, createServer, type Server, type Socket } from 'node:net';

import { expectPendingThrough } from './expect-pending-through';
import { FaultAssertionError } from './fault-assertion.error';
import { nextTurn } from './next-turn';

const afterTurns = async <T>(turns: number, value: T): Promise<T> => {
  for (let index = 0; index < turns; index += 1) {
    await nextTurn();
  }
  return value;
};

/** A witness with real I/O: one echo through TCP over loopback. */
const ioWitness = async (): Promise<{ once(): Promise<void>; close(): Promise<void> }> => {
  const served: Socket[] = [];
  const server: Server = createServer((socket) => {
    served.push(socket);
    socket.on('error', () => undefined);
    socket.pipe(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('no port');
  }
  const socket = connect(address.port, '127.0.0.1');
  socket.on('error', () => undefined);
  await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
  return {
    once: () =>
      new Promise<void>((resolve) => {
        socket.once('data', () => resolve());
        socket.write('.');
      }),
    // Closing before the close event of both sides: the close callbacks do not get into the window of the next check
    // (the I/O watch is shared by the process).
    close: async () => {
      const closed = [socket, ...served].map(
        (each) =>
          new Promise<void>((resolve) => (each.closed ? resolve() : each.once('close', () => resolve()))),
      );
      socket.destroy();
      for (const each of served) {
        each.destroy();
      }
      await Promise.all(closed);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};

describe('expectPendingThrough', () => {
  it('the work did not settle before the event — passes', async () => {
    const witness = await ioWitness();
    try {
      await expect(
        expectPendingThrough(
          afterTurns(50, 'late'),
          (async () => {
            await witness.once();
            await witness.once();
          })(),
        ),
      ).resolves.toBeUndefined();
    } finally {
      await witness.close();
    }
    await expect(expectPendingThrough(new Promise(() => undefined), { turns: 20 })).resolves.toBeUndefined();
  });

  it('resolved inside the window — a refusal with the value', async () => {
    await expect(expectPendingThrough(afterTurns(1, 'answer'), { turns: 10 }, 'GET')).rejects.toThrow(
      "GET: resolved with the value 'answer' inside the window",
    );
  });

  it('the default label is "work"; a nested value is shown up to depth 4', async () => {
    await expect(
      expectPendingThrough(Promise.resolve({ a: { b: { c: { d: 1 } } } }), { turns: 1 }),
    ).rejects.toThrow('work: resolved with the value { a: { b: { c: { d: 1 } } } } inside the window');
  });

  it('REJECTED inside the window — a refusal too: a freeze does not answer with an error either', async () => {
    const failing = afterTurns(1, null).then(() => {
      throw new Error('ECONNRESET');
    });
    const result = expectPendingThrough(failing, { turns: 10 });
    await expect(result).rejects.toBeInstanceOf(FaultAssertionError);
    await expect(expectPendingThrough(Promise.reject(new Error('ECONNRESET')), { turns: 1 })).rejects.toThrow(
      'rejected: ECONNRESET',
    );
    await expect(expectPendingThrough(Promise.reject('a string'), { turns: 1 })).rejects.toThrow(
      "rejected: 'a string'",
    );
  });

  it('a rejection of the work AFTER the window does not become unhandled', async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', listener);
    try {
      let fail: (error: Error) => void = () => undefined;
      const work = new Promise<never>((_, reject) => {
        fail = reject;
      });
      await expectPendingThrough(work, { turns: 2 });
      fail(new Error('later'));
      await afterTurns(5, null);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', listener);
    }
  });

  describe('the window must exist: otherwise "did not happen" means nothing', () => {
    it('the witness REJECTED (the direct client is not connected) — an assertion refusal, not green', async () => {
      const work = nextTurn().then(() => 'the answer arrived');
      const witness = (async () => {
        throw new Error('ECONNREFUSED of the direct client');
      })();
      await expect(expectPendingThrough(work, witness, 'GET')).rejects.toThrow(
        'GET: the window witness rejected (rejected: ECONNREFUSED of the direct client) — the window is not proven',
      );
    });

    it('the witness rejected AFTER a real wait — not proven either', async () => {
      const witness = afterTurns(3, null).then(() => {
        throw new Error('the direct client failed');
      });
      await expect(expectPendingThrough(new Promise(() => undefined), witness)).rejects.toThrow(
        'the window is not proven',
      );
    });

    it.each([
      ['an already resolved promise', () => Promise.resolve()],
      ['a loop of zero calls', () => (async () => undefined)()],
      ['a chain of microtasks without I/O', () => afterMicrotasks(50)],
    ])('the witness resolved right away (%s) — a zero-length window, a refusal', async (_name, witness) => {
      const work = nextTurn().then(() => 'the answer arrived');
      await expect(expectPendingThrough(work, witness())).rejects.toThrow('a zero-length window');
    });

    it('a call from the synchronous part of a macrotask with an already resolved witness — a zero-length window too', async () => {
      const { verdict } = await new Promise<{ verdict: Promise<void> }>((resolve) =>
        setImmediate(() =>
          resolve({ verdict: expectPendingThrough(new Promise(() => undefined), Promise.resolve()) }),
        ),
      );
      await expect(verdict).rejects.toThrow('a zero-length window');
    });

    it('a witness with one real network exchange — there is a window, it passes', async () => {
      const witness = await ioWitness();
      try {
        await expect(
          expectPendingThrough(new Promise(() => undefined), witness.once()),
        ).resolves.toBeUndefined();
      } finally {
        await witness.close();
      }
    });

    it.each([
      ['one nextTurn()', () => nextTurn()],
      ['a chain of 2 turns', () => afterTurns(2, 'window')],
    ])(
      'a witness shorter than two loop turns (%s) — a refusal: not a single network exchange makes it within it',
      async (_name, witness) => {
        await expect(expectPendingThrough(new Promise(() => undefined), witness())).rejects.toThrow(
          'was closed by a loop turn earlier than two turns',
        );
      },
    );

    it('the boundary: a witness of 3 turns is a window (two turns are enough for an exchange with a server in the same process)', async () => {
      await expect(
        expectPendingThrough(new Promise(() => undefined), afterTurns(3, 'window')),
      ).resolves.toBeUndefined();
    });

    it('a correctly answering server "did not answer" within a one-turn window — green before, a refusal now', async () => {
      const server = await ioWitness();
      const direct = await ioWitness();
      try {
        await expect(expectPendingThrough(server.once(), nextTurn())).rejects.toThrow(
          'was closed by a loop turn earlier than two turns',
        );
        // The same work against a window with a real exchange — the answer made it: "resolved inside the window".
        const twenty = (async () => {
          for (let index = 0; index < 20; index += 1) {
            await direct.once();
          }
        })();
        await expect(expectPendingThrough(server.once(), twenty)).rejects.toThrow('inside the window');
      } finally {
        await direct.close();
        await server.close();
      }
    });

    it('{ turns: 0 } is refused: a window of zero turns is always green', async () => {
      await expect(expectPendingThrough(Promise.resolve('already'), { turns: 0 })).rejects.toThrow(
        RangeError,
      );
    });
  });

  it('a lazy thenable runs exactly once', async () => {
    let executions = 0;
    const lazy: PromiseLike<never> = {
      // biome-ignore lint/suspicious/noThenProperty: it is exactly a lazy thenable (a query builder) that is checked
      then(onFulfilled, onRejected) {
        executions += 1;
        return new Promise<never>(() => undefined).then(onFulfilled, onRejected);
      },
    };
    await expectPendingThrough(lazy, { turns: 3 });
    expect(executions).toBe(1);
  });
});

/** A chain of `count` microtasks — it resolves without giving the event loop a single macrotask. */
const afterMicrotasks = async (count: number): Promise<void> => {
  for (let index = 0; index < count; index += 1) {
    await Promise.resolve();
  }
};
