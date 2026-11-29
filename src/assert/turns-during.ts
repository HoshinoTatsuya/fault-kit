import { AsyncResource, createHook, executionAsyncId } from 'node:async_hooks';
import { loopPhaseOf } from './loop-phase-of';
import { REAL_TIMERS } from './real-timers';
import { threadCpuMicros } from './thread-cpu-micros';
import type { TurnsDuringReport } from './turns-during-report.type';

/**
 * "Does the work yield the event loop" — by the work itself, not by a counter next to it.
 *
 * The work's code is traced through `async_hooks`: everything it started
 * (promises, timers, sockets) is its own; each entry into its callback is a section of its
 * code. Sections between which the event loop did not make a single turn
 * add up to one turn of the work. The result:
 * - `turns` — in how many turns the work ran. Waiting for I/O
 *   (a socket, a timer) does not inflate it: while the work waits, its code does not run;
 * - `longestTurnShare` — the share of the longest turn in the work's CPU
 *   time (thread time, `process.threadCpuUsage`). Synchronous processing of
 *   the whole volume after waiting for the network gives a share of about 1 with any number of
 *   waits before it; processing in batches with yielding gives about 1/the number of batches.
 *
 * The old `setImmediate` counter next to the work counted IDLE turns: while
 * the work waited for a socket, it spun tens of thousands of times a second, and
 * "waited, then 300 ms synchronously" gave thousands of "yields". Here idling is not
 * visible at all, and nothing spins: between turns of the work the package holds
 * not a single macrotask, so there is no ceiling — slow live work is not
 * rejected.
 *
 * The share is a ratio of two quantities of one thread of one run: a machine twice
 * as slow lengthens both the longest turn and the whole work. The time when the thread
 * is off the core (a busy machine) is included in neither. That is why the share
 * threshold does not depend on the machine's speed; the number of turns does not depend on it at all.
 *
 * The turn boundary is our own `setImmediate` (the check phase); a section started in
 * check puts it into the check of the NEXT turn, so an entry of the work in a phase
 * earlier than the previous one (a timer, I/O after check) is a new turn too.
 *
 * Limitations: `async_hooks` sees callbacks started from the work's code;
 * the phase of the first section (the caller's code) is unknown: a call from the check phase with
 * an immediate yield by a timer may glue the first two turns together;
 * foreign code the work waits for (a server in the same process) is not its own.
 * Work set up before the call (an already running loop) is not traced.
 * A refusal of the work is a refusal of this call.
 */
export const turnsDuring = async <T>(work: () => PromiseLike<T>): Promise<TurnsDuringReport<T>> => {
  const ours = new Set<number>();
  /** The loop phase in which a callback of a work resource runs (by the resource type); microtasks have no phase. */
  const phases = new Map<number, number>();
  let lastPhase: number | undefined;
  let scheduling = false;
  let depth = 0;
  let enteredAt = 0;
  let inTurn = false;
  let turnCpu = 0;
  let longest = 0;
  let total = 0;
  let turns = 0;
  let boundary: NodeJS.Immediate | undefined;
  const closeTurn = (): void => {
    boundary = undefined;
    inTurn = false;
    lastPhase = undefined;
    longest = Math.max(longest, turnCpu);
    turnCpu = 0;
  };
  const enter = (phase: number | undefined): void => {
    depth += 1;
    if (depth > 1) {
      return;
    }
    if (inTurn && phase !== undefined && lastPhase !== undefined && phase < lastPhase) {
      // A phase earlier than the previous one means the loop has already gone on to the next turn, and the boundary
      // set from the check phase waits for the check of the NEXT turn: the timers and
      // I/O of this turn would come before it and be glued to the previous one.
      if (boundary !== undefined) {
        REAL_TIMERS.clearImmediate(boundary);
      }
      closeTurn();
    }
    if (phase !== undefined) {
      lastPhase = phase;
    }
    if (!inTurn) {
      inTurn = true;
      turns += 1;
      // The end of a turn is the first macrotask after this section: our own setImmediate, not counted as the work.
      scheduling = true;
      try {
        boundary = REAL_TIMERS.setImmediate(closeTurn);
      } finally {
        scheduling = false;
      }
    }
    enteredAt = threadCpuMicros();
  };
  const leave = (): void => {
    depth -= 1;
    if (depth > 0) {
      return;
    }
    const spent = threadCpuMicros() - enteredAt;
    turnCpu += spent;
    total += spent;
  };
  const hook = createHook({
    init(asyncId, type) {
      if (!scheduling && ours.has(executionAsyncId())) {
        ours.add(asyncId);
        const phase = loopPhaseOf(type);
        if (phase !== undefined) {
          phases.set(asyncId, phase);
        }
      }
    },
    before(asyncId) {
      if (ours.has(asyncId)) {
        enter(phases.get(asyncId));
      }
    },
    after(asyncId) {
      if (ours.has(asyncId)) {
        leave();
      }
    },
  });
  hook.enable();
  const scope = new AsyncResource('fault-kit.turnsDuring');
  ours.add(scope.asyncId());
  try {
    const value = await scope.runInAsyncScope(work);
    return Object.freeze({
      value,
      turns,
      longestTurnShare: total > 0 ? Math.max(longest, turnCpu) / total : 0,
    });
  } finally {
    hook.disable();
    if (boundary !== undefined) {
      REAL_TIMERS.clearImmediate(boundary);
    }
    scope.emitDestroy();
  }
};
