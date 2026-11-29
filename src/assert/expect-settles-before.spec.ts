import { expectSettlesBefore } from './expect-settles-before';
import { FaultAssertionError } from './fault-assertion.error';
import { nextTurn } from './next-turn';

/** Work that resolves with a value after `turns` loop turns. */
const afterTurns = async <T>(turns: number, value: T): Promise<T> => {
  for (let index = 0; index < turns; index += 1) {
    await nextTurn();
  }
  return value;
};

const never = new Promise<never>(() => undefined);

describe('expectSettlesBefore', () => {
  it('the work before the deadline event — its value', async () => {
    await expect(expectSettlesBefore(afterTurns(2, 'done'), afterTurns(20, 'deadline'))).resolves.toBe(
      'done',
    );
  });

  it('the deadline event before the work — FaultAssertionError with the label', async () => {
    const result = expectSettlesBefore(never, afterTurns(2, 'deadline'), 'slot acquire');
    await expect(result).rejects.toBeInstanceOf(FaultAssertionError);
    await expect(expectSettlesBefore(never, Promise.resolve(), 'slot acquire')).rejects.toThrow(
      'slot acquire: did not settle before the deadline',
    );
    await expect(expectSettlesBefore(never, Promise.resolve())).rejects.toThrow(
      /^work: did not settle before the deadline$/,
    );
  });

  it('turns: work of 3 turns fits into 6 and does not fit into 1', async () => {
    await expect(expectSettlesBefore(afterTurns(3, 'a'), { turns: 6 })).resolves.toBe('a');
    await expect(expectSettlesBefore(afterTurns(3, 'b'), { turns: 1 })).rejects.toBeInstanceOf(
      FaultAssertionError,
    );
  });

  it('turns: the boundary is exact — work of N turns fits into N and does not fit into N-1', async () => {
    await expect(expectSettlesBefore(afterTurns(4, 'exactly'), { turns: 4 })).resolves.toBe('exactly');
    await expect(expectSettlesBefore(afterTurns(4, 'late'), { turns: 3 })).rejects.toBeInstanceOf(
      FaultAssertionError,
    );
  });

  it('turns: the window ends as soon as the work settled, not after all the turns', async () => {
    let turnsAfterDone = 0;
    let done = false;
    const counter = (): void => {
      if (done) {
        turnsAfterDone += 1;
      }
      if (turnsAfterDone < 1000) {
        setImmediate(counter);
      }
    };
    setImmediate(counter);
    await expectSettlesBefore(
      afterTurns(1, 'x').then((value) => {
        done = true;
        return value;
      }),
      { turns: 500 },
    );
    const seen = turnsAfterDone;
    turnsAfterDone = 1000;
    expect(seen).toBeLessThan(5);
  });

  it('turns: the window also ends when the work REJECTED', async () => {
    let turns = 0;
    let counting = true;
    const counter = (): void => {
      if (counting) {
        turns += 1;
        setImmediate(counter);
      }
    };
    setImmediate(counter);
    const failure = new Error('refusal');
    await expect(
      expectSettlesBefore(
        afterTurns(1, null).then(() => {
          throw failure;
        }),
        { turns: 500 },
      ),
    ).rejects.toBe(failure);
    counting = false;
    expect(turns).toBeLessThan(10);
  });

  it('the work rejected before the deadline — its refusal as is', async () => {
    const failure = new Error('the work refusal');
    await expect(expectSettlesBefore(Promise.reject(failure), never)).rejects.toBe(failure);
  });

  it('a rejection of the deadline promise also means the deadline came, the reason is in the text', async () => {
    const result = expectSettlesBefore(never, Promise.reject(new Error('the witness failed')));
    await expect(result).rejects.toBeInstanceOf(FaultAssertionError);
    await expect(expectSettlesBefore(never, Promise.reject(new Error('the witness failed')))).rejects.toThrow(
      'did not settle before the deadline (deadline witness rejected: the witness failed)',
    );
  });

  /**
   * Zero turns means "without a single macrotask": an already resolved promise and
   * a chain of microtasks fit. Previously the state was read synchronously, before
   * the microtask queue was drained, and the window { turns: 0 } did not see even
   * `Promise.resolve()`.
   */
  it('turns: { turns: 0 } — work on microtasks alone fits, work of one turn does not', async () => {
    await expect(expectSettlesBefore(Promise.resolve('right away'), { turns: 0 })).resolves.toBe(
      'right away',
    );
    let chain: Promise<string> = Promise.resolve('chain');
    for (let index = 0; index < 10; index += 1) {
      chain = chain.then((value) => value);
    }
    await expect(expectSettlesBefore(chain, { turns: 0 })).resolves.toBe('chain');
    await expect(expectSettlesBefore(afterTurns(1, 'late'), { turns: 0 })).rejects.toBeInstanceOf(
      FaultAssertionError,
    );
  });

  it('the number of turns is a non-negative integer', async () => {
    await expect(expectSettlesBefore(never, { turns: -1 })).rejects.toThrow(
      'the number of turns must be a non-negative integer, got -1',
    );
    await expect(expectSettlesBefore(never, { turns: 1.5 })).rejects.toThrow(RangeError);
  });

  it.each([1, 2, 3, 8])(
    'an outcome that arrived through a chain of %i microtasks AFTER the deadline event is late',
    async (hops) => {
      let fire: () => void = () => undefined;
      const deadline = new Promise<void>((resolve) => {
        fire = resolve;
      });
      let work: Promise<string> = deadline.then(() => 'after the deadline');
      for (let index = 1; index < hops; index += 1) {
        work = work.then((value) => value);
      }
      const result = expectSettlesBefore(work, deadline);
      fire();
      await expect(result).rejects.toBeInstanceOf(FaultAssertionError);
    },
  );

  it('an outcome that happened before the event in the same microtask queue made it', async () => {
    let finish: (value: string) => void = () => undefined;
    let fire: () => void = () => undefined;
    const work = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const deadline = new Promise<void>((resolve) => {
      fire = resolve;
    });
    const result = expectSettlesBefore(work, deadline);
    finish('earlier');
    fire();
    await expect(result).resolves.toBe('earlier');
  });

  it('a lazy thenable runs exactly once', async () => {
    let executions = 0;
    const lazy: PromiseLike<string> = {
      // biome-ignore lint/suspicious/noThenProperty: it is exactly a lazy thenable (a query builder) that is checked
      then(onFulfilled, onRejected) {
        executions += 1;
        return afterTurns(1, 'row').then(onFulfilled, onRejected);
      },
    };
    await expect(expectSettlesBefore(lazy, { turns: 10 })).resolves.toBe('row');
    expect(executions).toBe(1);
  });

  it('a promise of another realm (vm): runs once and counts', async () => {
    const { runInNewContext } = require('node:vm') as typeof import('node:vm');
    let executions = 0;
    const foreign = runInNewContext(
      'new Promise((resolve) => resolve("from another realm"))',
    ) as Promise<string>;
    const counted: PromiseLike<string> = {
      // biome-ignore lint/suspicious/noThenProperty: the number of then calls on a promise of another realm is counted
      then: (onFulfilled, onRejected) => {
        executions += 1;
        return foreign.then(onFulfilled, onRejected);
      },
    };
    expect(foreign instanceof Promise).toBe(false);
    await expect(expectSettlesBefore(counted, { turns: 5 })).resolves.toBe('from another realm');
    expect(executions).toBe(1);
  });
});
