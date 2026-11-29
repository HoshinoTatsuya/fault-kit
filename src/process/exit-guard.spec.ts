import { EventEmitter } from 'node:events';

import { realProcess } from '../real-process';
import { ExitGuard } from './exit-guard';
import { signalQuietly } from './signal-quietly';
import { SigtermIgnorer } from './sigterm-ignorer';

/**
 * The ExitGuard listeners are on the REAL process. Here, inside jest, the global
 * `process` is a copy, and a subscription to it would never fire: the spec finds
 * the marked package listener exactly on the real process and calls it.
 * The process exit itself (normal, SIGTERM, SIGINT, jest workers) is in
 * `exit-guard-jest.spec.ts`: a real jest 30 in a container.
 */
const GUARD_LISTENER = Symbol.for('@hoshinotatsuya/fault-kit/exit-guard/listener');
const guardListeners = (target: NodeJS.Process, event: 'exit' | 'SIGTERM' | 'SIGINT'): Array<() => void> =>
  (target as unknown as { listeners(name: string): Array<() => void> })
    .listeners(event)
    .filter((listener) => GUARD_LISTENER in listener);
const guardListener = (event: 'exit' | 'SIGTERM' | 'SIGINT'): (() => void) => {
  const found = guardListeners(realProcess, event);
  expect(found).toHaveLength(1);
  return found[0] as () => void;
};

describe('ExitGuard', () => {
  it('inside jest the global process is a copy: the package listeners are on the real process', async () => {
    expect(realProcess).not.toBe(process);
    const ignorer = SigtermIgnorer.start();
    await ignorer.ready;
    const counts = (['exit', 'SIGTERM', 'SIGINT'] as const).map((event) => [
      guardListeners(realProcess, event).length,
      guardListeners(process, event).length,
    ]);
    expect(counts).toEqual([
      [1, 0],
      [1, 0],
      [1, 0],
    ]);
    await ignorer.close();
  });

  it('a second process does not add listeners: there is one registry per real process', async () => {
    const first = SigtermIgnorer.start();
    const second = SigtermIgnorer.start();
    await Promise.all([first.ready, second.ready]);
    const counts = (['exit', 'SIGTERM', 'SIGINT'] as const).map(
      (event) => guardListeners(realProcess, event).length,
    );
    expect(counts).toEqual([1, 1, 1]);
    await Promise.all([first.close(), second.close()]);
  });

  it('a forgotten real process (close not called) — SIGKILL by the exit listener of the real process', async () => {
    const ignorer = SigtermIgnorer.start();
    await ignorer.ready;
    guardListener('exit')();
    expect(await ignorer.exited).toEqual({ code: null, signal: 'SIGKILL' });
  });

  it('an already reaped process — no signal is sent', async () => {
    const ignorer = SigtermIgnorer.start();
    await ignorer.ready;
    await ignorer.close();
    const kill = jest.spyOn(process, 'kill').mockImplementation(() => true);
    guardListener('exit')();
    expect(kill).not.toHaveBeenCalled();
  });

  it('a fake ChildProcess is not registered: its invented pid will not get a signal', () => {
    const fake = Object.assign(new EventEmitter(), { pid: 4242, exitCode: null, signalCode: null });
    const kill = jest.fn();
    ExitGuard.killOnExit(fake as never, kill);
    guardListener('exit')();
    expect(kill).not.toHaveBeenCalled();
  });

  it('SIGTERM with a foreign signal handler: it decides — the processes are not finished off, the package listener stays in place', async () => {
    const ignorer = SigtermIgnorer.start();
    await ignorer.ready;
    const foreign = jest.fn();
    realProcess.on('SIGTERM', foreign);
    try {
      guardListener('SIGTERM')();
      // Alive and handling signals: SIGKILL did not go to it.
      const term = ignorer.nextTerm();
      expect(signalQuietly(ignorer.pid, 'SIGTERM')).toBe(true);
      await term;
      expect([ignorer.child.exitCode, ignorer.child.signalCode]).toEqual([null, null]);
      expect(guardListeners(realProcess, 'SIGTERM')).toHaveLength(1);
    } finally {
      realProcess.removeListener('SIGTERM', foreign);
      await ignorer.close();
    }
  });
});
