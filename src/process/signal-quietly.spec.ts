import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { assertSignalablePid } from './assert-signalable-pid';
import { ShellWrappedProcess } from './shell-wrapped-process';
import { signalQuietly } from './signal-quietly';
import { SigtermIgnorer } from './sigterm-ignorer';

/**
 * The guard against `kill(-1)` (16.11.2026: the sentinel `child.pid ?? -1` under a mutant
 * sent SIGTERM to all of the user's processes). In this file `process.kill`
 * is substituted BEFORE each check: no call, including mutants, sends
 * a real signal — the first assertion of each check verifies exactly this.
 */
describe('a signal only to one process or group', () => {
  let kill: jest.SpyInstance;

  beforeEach(() => {
    kill = jest.spyOn(process, 'kill').mockImplementation(() => true);
  });

  const fakeChild = (pid: number): ChildProcess =>
    Object.assign(new EventEmitter(), {
      pid,
      exitCode: null,
      signalCode: null,
      stdin: null,
      stdout: new PassThrough(),
      stderr: null,
    }) as unknown as ChildProcess;

  it.each([
    ['-1 (all processes of the user)', -1],
    ['0 (the own group)', 0],
    ['1 (init/launchd)', 1],
    ['not a number', Number.NaN],
    ['fractional', 4242.5],
    ['infinity', Number.NEGATIVE_INFINITY],
  ])('pid %s — a refusal without a signal', (_name, pid) => {
    expect(jest.isMockFunction(process.kill)).toBe(true);
    expect(() => signalQuietly(pid, 'SIGTERM')).toThrow(RangeError);
    expect(() => assertSignalablePid(pid)).toThrow(RangeError);
    expect(kill).not.toHaveBeenCalled();
  });

  it('a process and a group with a real pid — the signal goes with the same pid', () => {
    expect(jest.isMockFunction(process.kill)).toBe(true);
    expect(signalQuietly(4242, 'SIGTERM')).toBe(true);
    expect(signalQuietly(-4242, 'SIGKILL')).toBe(true);
    expect(signalQuietly(2, 'SIGTERM')).toBe(true);
    expect(kill.mock.calls).toEqual([
      [4242, 'SIGTERM'],
      [-4242, 'SIGKILL'],
      [2, 'SIGTERM'],
    ]);
  });

  it('ShellWrappedProcess: the pid is taken at creation — a process losing its pid does not turn into -1', () => {
    expect(jest.isMockFunction(process.kill)).toBe(true);
    const child = fakeChild(4242);
    const wrapped = new ShellWrappedProcess(child);
    (child as { pid: number | undefined }).pid = undefined;
    expect(wrapped.pid).toBe(4242);
    wrapped.signal('SIGTERM');
    wrapped.signalGroup('SIGTERM');
    expect(kill.mock.calls).toEqual([
      [4242, 'SIGTERM'],
      [-4242, 'SIGTERM'],
    ]);
  });

  it('SigtermIgnorer: the pid is taken at creation — a process losing its pid does not turn into -1', () => {
    expect(jest.isMockFunction(process.kill)).toBe(true);
    const child = fakeChild(4243);
    const create = SigtermIgnorer as unknown as new (child: ChildProcess) => SigtermIgnorer;
    const ignorer = new create(child);
    (child as { pid: number | undefined }).pid = undefined;
    expect(ignorer.pid).toBe(4243);
  });

  it('without a pid neither the wrapper nor the ignoring process is created', () => {
    const child = Object.assign(fakeChild(1), { pid: undefined }) as unknown as ChildProcess;
    const create = SigtermIgnorer as unknown as new (child: ChildProcess) => SigtermIgnorer;
    expect(() => new ShellWrappedProcess(child)).toThrow('no pid');
    expect(() => new create(child)).toThrow('did not start');
    expect(kill).not.toHaveBeenCalled();
  });
});
