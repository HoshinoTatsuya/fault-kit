import { createHook, executionAsyncResource } from 'node:async_hooks';

import { REAL_TIMERS } from './real-timers';

/**
 * Watching an event window: whether at least TWO turns of the event loop have passed since the start
 * and what the last macrotask was — a loop turn (`setImmediate`,
 * `nextTick`) or I/O/a timer.
 *
 * A window that the loop itself closed (the witness is `nextTurn()` or two
 * `setImmediate`) earlier than two turns is not a window for network work: a server
 * in the same process reads a request in one poll phase, the client reads the reply
 * no earlier than in the next one. A witness resolved by I/O (an answer of a process
 * outside this one, a line from a pipe) is a real exchange even if it fit into
 * one turn: such a window is accepted.
 *
 * The type of a resource created during the watch is known from `init`; for one
 * created earlier (a `nextTurn()` witness computed before the call) — from
 * the resource itself: `Immediate` is a turn; promise reactions and `nextTick` (it
 * keeps the callback in an object literal) are not macrotasks and do not change the last one:
 * a stream that got data from a pipe hands it over through `nextTick`, and that is still
 * I/O; the rest is I/O and timers.
 */
export const watchTurns = (): { closedByLoopEarly(): boolean; stop(): void } => {
  const types = new Map<number, string>();
  let spanned = false;
  let lastLoopOnly = true;
  let second: NodeJS.Immediate | undefined;
  /** The callback kind: a turn macrotask, an I/O or timer macrotask, or not a macrotask at all. */
  const kindOf = (asyncId: number): 'loop' | 'io' | 'micro' => {
    const type = types.get(asyncId);
    if (type !== undefined) {
      return type === 'PROMISE' || type === 'TickObject' ? 'micro' : type === 'Immediate' ? 'loop' : 'io';
    }
    const resource = executionAsyncResource() as { constructor?: { name?: string } } | undefined;
    if (Object.prototype.toString.call(resource) === '[object Promise]') {
      return 'micro';
    }
    const name = resource?.constructor?.name;
    return name === 'Immediate' ? 'loop' : name === undefined || name === 'Object' ? 'micro' : 'io';
  };
  const hook = createHook({
    init(asyncId, type) {
      types.set(asyncId, type);
    },
    before(asyncId) {
      const kind = kindOf(asyncId);
      if (kind !== 'micro') {
        lastLoopOnly = kind === 'loop';
      }
    },
  });
  hook.enable();
  const first = REAL_TIMERS.setImmediate(() => {
    second = REAL_TIMERS.setImmediate(() => {
      spanned = true;
    });
  });
  return {
    closedByLoopEarly: () => !spanned && lastLoopOnly,
    stop: () => {
      hook.disable();
      REAL_TIMERS.clearImmediate(first);
      if (second !== undefined) {
        REAL_TIMERS.clearImmediate(second);
      }
    },
  };
};
