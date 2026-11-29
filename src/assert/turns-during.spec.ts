import { activeResources } from '../testing/active-resources';
import { startEchoServer } from '../testing/echo-server';
import { nextTurn } from './next-turn';
import { turnsDuring } from './turns-during';

/**
 * Work in batches: each line is a little computation, so that a batch weighs
 * noticeably more than the bookkeeping around it. The shares are compared with a threshold of 0.5: by measurement
 * (README) the correct shape gives 0.1–0.2, the defective one more than 0.9; the share is
 * a ratio of two times of one thread, it does not depend on the machine's speed.
 */
const ROWS = Array.from({ length: 200_000 }, (_, index) => index);
const BATCH = 20_000;
const BATCHES = ROWS.length / BATCH;
const weigh = (row: number): number => {
  let value = row;
  for (let step = 0; step < 20; step += 1) {
    value = (value * 31 + step) % 1_000_003;
  }
  return value;
};
const sumOf = (rows: readonly number[]): number => rows.reduce((sum, row) => sum + weigh(row), 0);
const EXPECTED = sumOf(ROWS);

/** The README recipe: "the longest turn is no more than half of the work" and "no fewer turns than batches". */
const recipe = (report: { turns: number; longestTurnShare: number }): boolean =>
  report.longestTurnShare < 0.5 && report.turns >= BATCHES;

describe('turnsDuring', () => {
  let echo: Awaited<ReturnType<typeof startEchoServer>>;

  beforeAll(async () => {
    echo = await startEchoServer();
  });

  afterAll(async () => {
    await echo.close();
  });

  it('synchronous work of any length — one turn, share 1', async () => {
    const report = await turnsDuring(async () => sumOf(ROWS));
    expect(report).toEqual({ value: EXPECTED, turns: 1, longestTurnShare: 1 });
  });

  it('await Promise.resolve() is not a yield: one turn', async () => {
    const report = await turnsDuring(async () => {
      for (let index = 0; index < 1000; index += 1) {
        await Promise.resolve();
      }
    });
    expect(report.turns).toBe(1);
  });

  it('five setImmediate yields — six turns', async () => {
    const report = await turnsDuring(async () => {
      for (let index = 0; index < 5; index += 1) {
        await nextTurn();
      }
    });
    expect(report.turns).toBe(6);
  });

  /**
   * A section in the check phase (after `setImmediate`) puts its turn boundary into
   * check too — of the NEXT loop turn. A work timer that matured by the timers phase
   * of that next turn ran before the boundary and was glued to the section
   * before it: two turns were counted as one, their time as one longest turn.
   */
  it('a section in the check phase, then a yield by a timer — different turns, the share is split', async () => {
    const burn = (): void => {
      // Longer than a millisecond: a 0 ms timer matures by the timers phase of the next turn.
      sumOf(ROWS.slice(0, 50_000));
    };
    const report = await turnsDuring(async () => {
      await nextTurn();
      // The timer is set before the computation: by the next turn it has already matured.
      const tick = new Promise((resolve) => setTimeout(resolve, 0));
      burn();
      await tick;
      burn();
    });
    expect(report.turns).toBe(3);
    expect(report.longestTurnShare).toBeLessThan(0.8);
  });

  it('a refusal of the work is a refusal of the call', async () => {
    await expect(
      turnsDuring(async () => {
        throw new Error('broken');
      }),
    ).rejects.toThrow('broken');
  });

  it('with I/O: the correct one (batches with yielding) — the recipe is green, the defective one (waited for the network, then everything synchronously) — red', async () => {
    const good = await turnsDuring(async () => {
      await echo.roundTrip();
      let sum = 0;
      for (let start = 0; start < ROWS.length; start += BATCH) {
        sum += sumOf(ROWS.slice(start, start + BATCH));
        await nextTurn();
      }
      return sum;
    });
    const bad = await turnsDuring(async () => {
      await echo.roundTrip();
      return sumOf(ROWS);
    });
    expect([good.value, bad.value]).toEqual([EXPECTED, EXPECTED]);
    expect({ good: recipe(good), bad: recipe(bad) }).toEqual({ good: true, bad: false });
  });

  it('many network waits, then everything synchronously — red: the number of turns is made up by waiting, the share gives it away', async () => {
    const bad = await turnsDuring(async () => {
      for (let index = 0; index < BATCHES; index += 1) {
        await echo.roundTrip();
      }
      return sumOf(ROWS);
    });
    expect(bad.turns).toBeGreaterThanOrEqual(BATCHES);
    expect(bad.longestTurnShare).toBeGreaterThan(0.5);
    expect(recipe(bad)).toBe(false);
  });

  it('everything synchronously, THEN network waits — red: the longest turn is not the last one, the share remembers it', async () => {
    const bad = await turnsDuring(async () => {
      const sum = sumOf(ROWS);
      for (let index = 0; index < BATCHES; index += 1) {
        await echo.roundTrip();
      }
      return sum;
    });
    expect(bad.value).toBe(EXPECTED);
    expect(bad.turns).toBeGreaterThanOrEqual(BATCHES);
    expect(bad.longestTurnShare).toBeGreaterThan(0.5);
  });

  it('a yield by a network wait on each batch is a yield too: the recipe is green', async () => {
    const good = await turnsDuring(async () => {
      let sum = 0;
      for (let start = 0; start < ROWS.length; start += BATCH) {
        sum += sumOf(ROWS.slice(start, start + BATCH));
        await echo.roundTrip();
      }
      return sum;
    });
    expect(good.value).toBe(EXPECTED);
    expect(recipe(good)).toBe(true);
  });

  it('foreign synchronous work nearby is not attributed to the work', async () => {
    let foreignRan = false;
    // A foreign timer set before the call fires in the middle of the work and weighs three times more than it.
    const foreign = setTimeout(() => {
      sumOf(ROWS);
      sumOf(ROWS);
      sumOf(ROWS);
      foreignRan = true;
    }, 1);
    const good = await turnsDuring(async () => {
      let sum = 0;
      for (let start = 0; start < ROWS.length; start += BATCH) {
        sum += sumOf(ROWS.slice(start, start + BATCH));
        await echo.roundTrip();
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
      return sum;
    });
    clearTimeout(foreign);
    expect(foreignRan).toBe(true);
    expect(recipe(good)).toBe(true);
  });

  it('while the work waits, the package spins and holds nothing: a wait of any length does not hit a ceiling', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let atGate: () => void = () => undefined;
    const reachedGate = new Promise<void>((resolve) => {
      atGate = resolve;
    });
    const running = turnsDuring(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      atGate();
      await gate;
      for (let index = 0; index < 20; index += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return 'waited';
    });
    // The work reached the gate and waits: 20 loop turns — and not a single package macrotask in the queue.
    await reachedGate;
    for (let turn = 0; turn < 20; turn += 1) {
      await nextTurn();
    }
    const whileWaiting = process.getActiveResourcesInfo().filter((kind) => kind === 'Immediate');
    release();
    const report = await running;
    expect({ whileWaiting, value: report.value }).toEqual({ whileWaiting: [], value: 'waited' });
    // The start, the first timer, the gate and 20 more timers.
    expect(report.turns).toBe(23);
  });

  it('nothing hangs after a return and after a refusal', async () => {
    await nextTurn();
    const baseline = activeResources();
    await turnsDuring(async () => {
      await nextTurn();
      await nextTurn();
    });
    await expect(
      turnsDuring(async () => {
        await nextTurn();
        throw new Error('broken');
      }),
    ).rejects.toThrow('broken');
    await nextTurn();
    expect(activeResources()).toEqual(baseline);
  });
});
