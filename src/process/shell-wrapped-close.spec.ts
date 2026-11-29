import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';

import { listProcesses } from './list-processes';
import { orphansOf } from './orphans-of';
import type { ProcessInfo } from './process-info.type';
import { ShellWrappedProcess } from './shell-wrapped-process';
import { SigtermIgnorer } from './sigterm-ignorer';

jest.mock('./list-processes');

/**
 * The `close()` cleanup against a FAKE process table. `process.kill`
 * is substituted before each check: no call, including mutants, sends
 * a real signal — the first assertion of each check verifies exactly this.
 * Mutations of this code run only in a Linux container (see "Testing and development" in the README).
 */
const SHELL = 5000;

const proc = (pid: number, ppid: number, pgid: number, extra: Partial<ProcessInfo> = {}): ProcessInfo => ({
  pid,
  ppid,
  pgid,
  state: 'S',
  startedAt: `t${pid}`,
  command: `cmd${pid}`,
  ...extra,
});

/** The spec process itself and its parent are in every table: the cleanup must see them and not touch them. */
const self = (): ProcessInfo[] => [
  proc(process.pid, process.ppid, process.pid, { command: 'jest' }),
  proc(process.ppid, 1, process.ppid, { command: 'runner' }),
];

const fakeShell = (): ChildProcess & { exitCode: number | null; signalCode: NodeJS.Signals | null } =>
  Object.assign(new EventEmitter(), {
    pid: SHELL,
    exitCode: null,
    signalCode: null,
    stdin: null,
    stdout: null,
    stderr: null,
  }) as unknown as ChildProcess & { exitCode: number | null; signalCode: NodeJS.Signals | null };

describe('ShellWrappedProcess.close: one-by-one signals only to re-checked ones', () => {
  let kill: jest.SpyInstance;
  let shell: ReturnType<typeof fakeShell>;
  const table = jest.mocked(listProcesses);

  const reap = (signal: NodeJS.Signals | null, code: number | null = null): void => {
    shell.signalCode = signal;
    shell.exitCode = code;
    shell.emit('exit', code, signal);
  };

  beforeEach(() => {
    shell = fakeShell();
    kill = jest.spyOn(process, 'kill').mockImplementation((pid: number, signal?: string | number) => {
      if (
        Math.abs(pid) === SHELL &&
        signal === 'SIGKILL' &&
        shell.exitCode === null &&
        shell.signalCode === null
      ) {
        queueMicrotask(() => reap('SIGKILL'));
      }
      return true;
    });
  });

  afterEach(() => {
    table.mockReset();
  });

  const killed = (): Array<[number, unknown]> =>
    (kill.mock.calls as Array<[number, unknown]>).map(([pid, signal]) => [pid, signal]);

  it('the shell is alive: SIGKILL to the group and the shell, then to a group member and a descendant in its own session; a foreign one is untouched', async () => {
    expect(jest.isMockFunction(process.kill)).toBe(true);
    table.mockResolvedValue([
      ...self(),
      proc(SHELL, process.pid, SHELL),
      proc(5001, SHELL, SHELL),
      proc(5002, 5001, 5002),
      proc(5006, 1, SHELL),
      proc(6000, 1, 6000),
    ]);
    await new ShellWrappedProcess(shell).close();
    const calls = killed();
    expect(calls.slice(0, 2)).toEqual([
      [-SHELL, 'SIGKILL'],
      [SHELL, 'SIGKILL'],
    ]);
    // 5006 is a group member already reparented (not a descendant): finished off only because the group is ours.
    expect(calls.slice(2).sort()).toEqual([
      [5001, 'SIGKILL'],
      [5002, 'SIGKILL'],
      [5006, 'SIGKILL'],
    ]);
  });

  /**
   * The shell was reaped while the table was being taken AFTER the signal: the "not reaped" flag
   * taken before the read is stale — the group number may have been freed and gone
   * to a foreign leader whose members got into this same table. By the group — nobody.
   */
  it('the shell was reaped during the cleanup table read: a group member not seen before is untouched', async () => {
    expect(jest.isMockFunction(process.kill)).toBe(true);
    table
      .mockImplementationOnce(async () => [...self(), proc(SHELL, process.pid, SHELL)])
      .mockImplementationOnce(async () => {
        if (shell.exitCode === null && shell.signalCode === null) {
          reap('SIGKILL');
        }
        return [
          ...self(),
          proc(SHELL, 1, SHELL, { startedAt: 'later', command: 'foreign-leader' }),
          proc(7000, SHELL, SHELL, { command: 'foreign-member' }),
        ];
      });
    await new ShellWrappedProcess(shell).close();
    expect(killed()).toEqual([
      [-SHELL, 'SIGKILL'],
      [SHELL, 'SIGKILL'],
    ]);
  });

  it('the shell was reaped while the descendant snapshot was being taken: neither the group nor its pid gets a signal', async () => {
    expect(jest.isMockFunction(process.kill)).toBe(true);
    table.mockImplementation(async () => {
      if (shell.exitCode === null && shell.signalCode === null) {
        reap(null, 0);
      }
      return [...self(), proc(5002, 1, 5002)];
    });
    await new ShellWrappedProcess(shell).close();
    expect(killed()).toEqual([]);
  });

  it('the shell is already reaped: neither the group nor its pid gets a signal; a group member and an orphan from the snapshot before the reap are finished off', async () => {
    expect(jest.isMockFunction(process.kill)).toBe(true);
    table.mockResolvedValue([
      ...self(),
      proc(SHELL, process.pid, SHELL),
      proc(5001, 1, SHELL),
      proc(5002, SHELL, 5002),
      proc(5003, SHELL, 5003),
    ]);
    const wrapped = new ShellWrappedProcess(shell);
    const snapshot = await wrapped.descendants();
    // The snapshot is the descendants; a group member already reparented (5001) was remembered by the wrapper with the same table read.
    expect(snapshot.map((info) => info.pid)).toEqual([5002, 5003]);
    reap('SIGTERM');
    table.mockResolvedValue([
      ...self(),
      proc(5001, 1, SHELL),
      proc(5002, 1, 5002),
      proc(5003, 1, 5003, { startedAt: 'later' }),
      proc(5007, 1, SHELL),
      proc(6000, 1, 6000),
    ]);
    await wrapped.close();
    // 5007 is a group member with the same number that did not exist before the reap: not provably ours, untouched.
    expect(killed().sort()).toEqual([
      [5001, 'SIGKILL'],
      [5002, 'SIGKILL'],
    ]);
  });

  it('the group number went to a foreign leader, that one exited, its members are alive: after the shell reap — nobody by the group', async () => {
    expect(jest.isMockFunction(process.kill)).toBe(true);
    reap(null, 0);
    // There is no process with the group number in the table (the foreign leader exited), the members of its group are 7001 and 7002.
    table.mockResolvedValue([...self(), proc(7001, 1, SHELL), proc(7002, 7001, SHELL)]);
    await new ShellWrappedProcess(shell).close();
    expect(killed()).toEqual([]);
  });

  it('the same start time and the same command, but another pid — not that process (macOS: ps precision is a second)', async () => {
    expect(jest.isMockFunction(process.kill)).toBe(true);
    const same = { startedAt: 'Mon Nov 17 09:00:00 2026', command: 'node worker.js' };
    table.mockResolvedValue([...self(), proc(SHELL, process.pid, SHELL), proc(5002, SHELL, 5002, same)]);
    const wrapped = new ShellWrappedProcess(shell);
    await wrapped.descendants();
    reap(null, 0);
    // 5002 exited; a neighbouring worker with the same command started in the same second got pid 5003.
    table.mockResolvedValue([...self(), proc(5003, 1, 5003, same)]);
    await wrapped.close();
    expect(killed()).toEqual([]);
  });

  it('the pid of a process from the snapshot went to another one (a different start time or command) — untouched', async () => {
    expect(jest.isMockFunction(process.kill)).toBe(true);
    table.mockResolvedValue([...self(), proc(SHELL, process.pid, SHELL), proc(5002, SHELL, 5002)]);
    const wrapped = new ShellWrappedProcess(shell);
    await wrapped.descendants();
    reap(null, 0);
    table.mockResolvedValue([...self(), proc(5002, 1, 5002, { command: 'a foreign program' })]);
    await wrapped.close();
    expect(killed()).toEqual([]);
  });

  it('the shell pid went to another process — its group is not ours: nobody by the group', async () => {
    expect(jest.isMockFunction(process.kill)).toBe(true);
    reap(null, 0);
    table.mockResolvedValue([
      ...self(),
      proc(SHELL, 1, SHELL, { command: 'a foreign leader' }),
      proc(5004, SHELL, SHELL),
    ]);
    await new ShellWrappedProcess(shell).close();
    expect(killed()).toEqual([]);
  });

  /** The shell was reaped after the snapshot: the snapshot (descendants and group members) was taken while the group number was its own. */
  const reapedAfterSnapshot = async (
    before: readonly ProcessInfo[],
    after: readonly ProcessInfo[],
    options: { readonly killLimit?: number } = {},
  ): Promise<ShellWrappedProcess> => {
    shell = fakeShell();
    table.mockResolvedValue([...before]);
    const wrapped = new ShellWrappedProcess(shell, options);
    await wrapped.descendants();
    reap(null, 0);
    table.mockResolvedValue([...after]);
    return wrapped;
  };

  it('EPERM on one victim: the others are still finished off, close is rejected with the list of survivors', async () => {
    expect(jest.isMockFunction(process.kill)).toBe(true);
    const wrapped = await reapedAfterSnapshot(
      [
        ...self(),
        proc(SHELL, process.pid, SHELL),
        proc(5001, SHELL, SHELL),
        proc(5002, SHELL, SHELL),
        proc(5003, SHELL, SHELL),
      ],
      [...self(), proc(5001, 1, SHELL), proc(5002, 1, SHELL), proc(5003, 1, SHELL)],
    );
    kill.mockImplementation((pid: number) => {
      if (pid === 5001) {
        throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
      }
      return true;
    });
    await expect(wrapped.close()).rejects.toThrow('cleanup did not kill 1 of 3: 5001: kill EPERM');
    expect(killed().sort()).toEqual([
      [5001, 'SIGKILL'],
      [5002, 'SIGKILL'],
      [5003, 'SIGKILL'],
    ]);
  });

  it('the selection touched the spec process — a refusal without a single one-by-one signal', async () => {
    expect(jest.isMockFunction(process.kill)).toBe(true);
    const broken = [
      proc(process.pid, process.ppid, SHELL, { command: 'jest' }),
      proc(process.ppid, 1, process.ppid),
      proc(SHELL, process.pid, SHELL),
      proc(5001, 1, SHELL),
    ];
    const wrapped = await reapedAfterSnapshot(broken, broken);
    await expect(wrapped.close()).rejects.toThrow(
      `the cleanup touched the spec process or its ancestors (${process.pid})`,
    );
    expect(killed()).toEqual([]);
  });

  it('the selection touched an ancestor of the spec process — a refusal too', async () => {
    expect(jest.isMockFunction(process.kill)).toBe(true);
    const broken = [
      proc(process.pid, process.ppid, process.pid),
      proc(process.ppid, 1, SHELL, { command: 'runner' }),
      proc(SHELL, process.pid, SHELL),
    ];
    const wrapped = await reapedAfterSnapshot(broken, broken);
    await expect(wrapped.close()).rejects.toThrow(String(process.ppid));
    expect(killed()).toEqual([]);
  });

  it('more victims than the ceiling — a refusal without one-by-one signals; a raised ceiling — all are finished off', async () => {
    expect(jest.isMockFunction(process.kill)).toBe(true);
    const members = Array.from({ length: 65 }, (_, index) => proc(7000 + index, 1, SHELL));
    const before = [...self(), proc(SHELL, process.pid, SHELL), ...members];
    const over = await reapedAfterSnapshot(before, [...self(), ...members]);
    await expect(over.close()).rejects.toThrow(
      'the cleanup found 65 processes — more than the ceiling of 64',
    );
    expect(killed()).toEqual([]);
    const raised = await reapedAfterSnapshot(before, [...self(), ...members], { killLimit: 65 });
    await raised.close();
    expect(killed()).toHaveLength(65);
  });

  it('zombies and the shell itself are not finished off one by one', async () => {
    expect(jest.isMockFunction(process.kill)).toBe(true);
    const wrapped = await reapedAfterSnapshot(
      [
        ...self(),
        proc(SHELL, process.pid, SHELL),
        proc(5001, 1, SHELL),
        proc(5005, 1, SHELL, { state: 'Ss' }),
      ],
      [
        ...self(),
        proc(SHELL, 1, SHELL, { state: 'Z' }),
        proc(5001, 1, SHELL, { state: 'Z' }),
        proc(5005, 1, SHELL, { state: 'Ss' }),
      ],
    );
    await wrapped.close();
    expect(killed()).toEqual([[5005, 'SIGKILL']]);
  });

  it('after the shell was reaped: signal and signalGroup — false without a signal; a descendant snapshot — a refusal', async () => {
    expect(jest.isMockFunction(process.kill)).toBe(true);
    const wrapped = new ShellWrappedProcess(shell);
    reap('SIGTERM');
    expect([wrapped.signal('SIGTERM'), wrapped.signalGroup('SIGKILL')]).toEqual([false, false]);
    await expect(wrapped.descendants()).rejects.toThrow('has already exited');
    expect(killed()).toEqual([]);
  });

  it('orphansOf with exited: nobody by the group (the number may have gone to others), only by the snapshot', async () => {
    const tracked = [proc(5004, 1, SHELL)];
    table.mockResolvedValue([
      ...self(),
      proc(SHELL, 1, SHELL, { command: 'a foreign leader' }),
      proc(5004, 1, SHELL),
      proc(5005, SHELL, SHELL),
    ]);
    expect((await orphansOf(SHELL)).map((info) => info.pid)).toEqual([5004, 5005]);
    expect((await orphansOf(SHELL, { exited: true, tracked })).map((info) => info.pid)).toEqual([5004]);
    // The foreign leader exited, its members are alive: previously "there is no process with the group number" counted the group as ours.
    table.mockResolvedValue([...self(), proc(7001, 1, SHELL), proc(7002, 7001, SHELL)]);
    expect((await orphansOf(SHELL, { exited: true, tracked })).map((info) => info.pid)).toEqual([]);
  });

  it('orphansOf with exited without a snapshot — a refusal: "no orphans" would be an empty selection', async () => {
    table.mockResolvedValue([...self(), proc(7001, 1, SHELL)]);
    await expect(orphansOf(SHELL, { exited: true })).rejects.toThrow('there is no snapshot');
    await expect(orphansOf(SHELL, { exited: true, tracked: [] })).rejects.toThrow('there is no snapshot');
  });

  it('orphansOf by the snapshot: the same pid with another start time is another process, not an orphan', async () => {
    table.mockResolvedValue([...self(), proc(5002, 1, 5002, { startedAt: 'later' })]);
    expect(await orphansOf(SHELL, { exited: true, tracked: [proc(5002, SHELL, 5002)] })).toEqual([]);
    table.mockResolvedValue([...self(), proc(5002, 1, 5002)]);
    expect(
      (await orphansOf(SHELL, { exited: true, tracked: [proc(5002, SHELL, 5002)] })).map((info) => info.pid),
    ).toEqual([5002]);
  });

  /** The same class as the cleanup: "is it reaped" is judged by the state AFTER the table read. */
  it('orphans(): the shell was reaped during the table read — nobody by the group, only by the snapshot', async () => {
    table.mockResolvedValueOnce([...self(), proc(SHELL, process.pid, SHELL), proc(5001, SHELL, SHELL)]);
    const wrapped = new ShellWrappedProcess(shell);
    await wrapped.descendants();
    table.mockImplementationOnce(async () => {
      reap('SIGTERM');
      return [...self(), proc(5001, 1, SHELL), proc(7000, 1, SHELL, { command: 'a foreign group member' })];
    });
    expect((await wrapped.orphans()).map((info) => info.pid)).toEqual([5001]);
  });

  it("orphans() of the wrapper after the reap: by the wrapper's snapshot, without a snapshot — a refusal", async () => {
    table.mockResolvedValue([
      ...self(),
      proc(SHELL, process.pid, SHELL),
      proc(5001, 1, SHELL),
      proc(5002, SHELL, 5002),
    ]);
    const wrapped = new ShellWrappedProcess(shell);
    await wrapped.descendants();
    reap('SIGTERM');
    table.mockResolvedValue([...self(), proc(5001, 1, SHELL), proc(5002, 1, 5002), proc(5009, 1, SHELL)]);
    expect((await wrapped.orphans()).map((info) => info.pid)).toEqual([5001, 5002]);
    const blind = new ShellWrappedProcess(fakeShell());
    (blind.shell as unknown as { exitCode: number }).exitCode = 0;
    await expect(blind.orphans()).rejects.toThrow('there is no snapshot');
  });

  it('a process without a pid: a spawn failure that came as an event after the constructor does not crash the spec process', async () => {
    const noPid = Object.assign(fakeShell(), { pid: undefined }) as unknown as ChildProcess;
    expect(() => new ShellWrappedProcess(noPid)).toThrow('no pid');
    const create = SigtermIgnorer as unknown as new (child: ChildProcess) => SigtermIgnorer;
    const noPidIgnorer = Object.assign(fakeShell(), {
      pid: undefined,
      stdout: null,
    }) as unknown as ChildProcess;
    expect(() => new create(noPidIgnorer)).toThrow('did not start');
    expect(() => noPid.emit('error', new Error('spawn ENOENT'))).not.toThrow();
    expect(() => noPidIgnorer.emit('error', new Error('spawn ENOENT'))).not.toThrow();
  });

  it('killLimit is a non-negative integer', () => {
    expect(() => new ShellWrappedProcess(shell, { killLimit: -1 })).toThrow(RangeError);
    expect(() => new ShellWrappedProcess(shell, { killLimit: 1.5 })).toThrow(RangeError);
  });

  it('SigtermIgnorer.close: an already reaped one gets no signal', async () => {
    expect(jest.isMockFunction(process.kill)).toBe(true);
    const child = Object.assign(fakeShell(), { stdout: new (require('node:stream').PassThrough)() });
    const create = SigtermIgnorer as unknown as new (child: ChildProcess) => SigtermIgnorer;
    const ignorer = new create(child);
    child.exitCode = 0;
    child.emit('exit', 0, null);
    await ignorer.close();
    expect(killed()).toEqual([]);
  });
});
