import { ChildProcess } from 'node:child_process';
import { constants } from 'node:os';

import { realProcess } from '../real-process';
import type { ExitGuardRegistry } from './exit-guard-registry.type';

/**
 * Finish off what the package started when the spec process exits, if the spec did not call
 * `close()` (it failed earlier, the runner ends the process). The listeners are on the
 * REAL process (`realProcess`): jest gives the spec a copy of `process`
 * that never exits, and a subscription to it never fired.
 *
 * - 'exit' — a normal exit (`process.exit`, the end of the event loop, a jest worker
 *   on the end message); only synchronous work is possible in it — `kill` is such;
 * - SIGTERM and SIGINT — this is how jest-worker removes a worker that did not exit and how
 *   a run is interrupted. If nobody else is subscribed to the signal, the process
 *   finishes off its own and ends with the same signal, as it would end without the
 *   package (pid 1 in a container does not deliver a signal to itself by default —
 *   then an exit with code 128 + the number). If there is another listener, it decides:
 *   the process may not end at all, and if it does end, 'exit' fires.
 *
 * An exit by SIGKILL (and by a signal without a handler, other than these two) is not
 * intercepted by anything — this is a limitation.
 */
export class ExitGuard {
  /** The registry key on the real process; the number is the version of the registry shape. */
  private static readonly _registryKey = Symbol.for('@hoshinotatsuya/fault-kit/exit-guard@1');

  /**
   * The marker of the package's listeners on the process: a listener of another version of the package (its own
   * registry) is not a "foreign handler", otherwise two versions would yield the signal to each
   * other and the process would not end at all.
   */
  private static readonly _listenerMark = Symbol.for('@hoshinotatsuya/fault-kit/exit-guard/listener');

  /** Signals on which the spec process ends normally: jest-worker removes a worker with SIGTERM, Ctrl+C is SIGINT. */
  private static readonly _terminating = ['SIGTERM', 'SIGINT'] as const;

  public static killOnExit(child: ChildProcess, kill: () => void): void {
    // Only a real child process: a fake from a spec has an invented pid, and a signal by it would go to someone else.
    if (!(child instanceof ChildProcess)) {
      return;
    }
    const { live } = ExitGuard._registry();
    live.set(child, kill);
    child.once('exit', () => live.delete(child));
  }

  private static _registry(): ExitGuardRegistry {
    const holder = realProcess as unknown as Record<symbol, ExitGuardRegistry | undefined>;
    const existing = holder[ExitGuard._registryKey];
    if (existing !== undefined) {
      return existing;
    }
    const registry: ExitGuardRegistry = { live: new Map() };
    // Non-enumerable and a symbol: the copies of the process jest makes do not carry it over.
    Object.defineProperty(realProcess, ExitGuard._registryKey, { value: registry, enumerable: false });
    const onExit = (): void => ExitGuard._killAll(registry.live);
    realProcess.once('exit', Object.assign(onExit, { [ExitGuard._listenerMark]: true }));
    for (const signal of ExitGuard._terminating) {
      const onSignal = (): void => {
        if (realProcess.listeners(signal).some((listener) => !(ExitGuard._listenerMark in listener))) {
          return;
        }
        ExitGuard._killAll(registry.live);
        realProcess.removeListener(signal, onSignal);
        if (realProcess.listenerCount(signal) > 0) {
          return; // a listener of another package version is still ahead: it will end the process
        }
        if (realProcess.pid > 1) {
          realProcess.kill(realProcess.pid, signal);
        } else {
          realProcess.exit(128 + constants.signals[signal]);
        }
      };
      realProcess.on(signal, Object.assign(onSignal, { [ExitGuard._listenerMark]: true }));
    }
    return registry;
  }

  private static _killAll(live: ExitGuardRegistry['live']): void {
    // A process reaped by Node is removed from the registry in the same tick as the 'exit' event (the exit code
    // is set synchronously before it), so everything in the registry is not reaped yet: the pid and the group are its own.
    for (const kill of live.values()) {
      try {
        kill();
      } catch {
        // The exit of the spec process must not fail because of the cleanup: what remains will be found by orphansOf.
      }
    }
  }
}
