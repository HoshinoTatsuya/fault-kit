import { createHook } from 'node:async_hooks';

/**
 * Live (and process-holding) timers set up by the SPEC's code — not
 * by the test runner and not what lived in the process before this module was loaded.
 *
 * Runner timers: the deferred redraw of the jest reporter's status line
 * (`Status._debouncedEmit`), the jest-circus test ceiling timer. When jest
 * runs a file in its own process, they live next to the spec: a test longer than
 * a second sets up a reporter timer, it got into the "base" of the next resource
 * check and fired by its end — the check "the primitive released everything"
 * went red on correct code depending on the test order. A timer is the
 * runner's if the frame that called `setTimeout` is jest code in node_modules.
 *
 * Timers set up BEFORE the module was loaded (a jest worker between files,
 * the previous file of the same worker) were not seen by the hook at all: previously they were counted
 * by subtraction "all active minus the runner's", and such a timer firing
 * in the middle of a check turned it red on correct code (jest 30.5, 2 runs out of 4).
 * Now only timers whose creation the hook saw are counted — the spec code
 * loads this module before setting up its own.
 */
export const SPEC_TIMERS: { refCount(): number } = ((): { refCount(): number } => {
  const runnerFrame =
    /[\\/]node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?(?:@jest[\\/]|jest-[\w-]+[\\/])/;
  const timers = new Map<number, { hasRef(): boolean; _destroyed?: boolean }>();
  createHook({
    init(asyncId, type, _trigger, resource) {
      if (type !== 'Timeout') {
        return;
      }
      const limit = Error.stackTraceLimit;
      Error.stackTraceLimit = 30;
      const frames = String(new Error().stack).split('\n').slice(1);
      Error.stackTraceLimit = limit;
      // The frame that called setTimeout/setInterval: above it are this listener itself and node internals.
      const at = frames.findIndex((frame) => /\bset(?:Timeout|Interval)\b/.test(frame));
      const caller = at < 0 ? undefined : frames[at + 1];
      if (caller === undefined || !runnerFrame.test(caller)) {
        timers.set(asyncId, resource as { hasRef(): boolean; _destroyed?: boolean });
      }
    },
    destroy(asyncId) {
      timers.delete(asyncId);
    },
  }).enable();
  // A timer removed from accounting (unref) is not visible in process.getActiveResourcesInfo() — and is not counted here.
  // One cleared by clearTimeout or one that fired — neither: the hook's destroy event comes later, while `_destroyed`
  // is set right away (hasRef() is still true for it).
  return {
    refCount: () =>
      [...timers.values()].filter((timer) => timer._destroyed !== true && timer.hasRef()).length,
  };
})();
