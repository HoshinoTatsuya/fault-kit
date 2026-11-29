/**
 * The phase in which a callback of a resource of type `type` runs: a timer — timers,
 * `setImmediate` — check, promises and `nextTick` — no phase (in the same
 * macrotask), the rest (sockets, files, DNS) — poll.
 */
export const loopPhaseOf = (type: string): number | undefined => {
  if (type === 'PROMISE' || type === 'TickObject' || type === 'Microtask') {
    return undefined;
  }
  if (type === 'Timeout') {
    return 0; // timers
  }
  // The order of libuv turn phases: timers (0) → poll, I/O (1) → check, setImmediate (2).
  return type === 'Immediate' ? 2 : 1;
};
