import { REAL_TIMERS } from './real-timers';

/**
 * A callback that runs when the current microtask queue is empty —
 * earlier than any macrotask (a timer, I/O, `setImmediate`). A promise
 * resolved before it resolved "right away": without a single visit to the event
 * loop.
 *
 * Two `nextTick`s with a microtask between them: a `nextTick` set from a
 * microtask runs after the microtask queue is drained, while one
 * set from the synchronous part of a macrotask runs BEFORE it; the second stage
 * covers this case.
 */
export const afterMicrotaskDrain = (callback: () => void): void => {
  // The real nextTick and a promise microtask: jest fake timers substitute both nextTick and queueMicrotask.
  REAL_TIMERS.nextTick(() => {
    void Promise.resolve().then(() => REAL_TIMERS.nextTick(callback));
  });
};
