import { spawn } from 'node:child_process';

import { expectSameMembers } from '../assert/expect-same-members';
import { settledResources } from '../testing/settled-resources';
import { descendantsOf } from './descendants-of';
import { orphansOf } from './orphans-of';
import { processInfoOf } from './process-info-of';
import type { ShellWrappedProcess } from './shell-wrapped-process';
import { signalQuietly } from './signal-quietly';
import { spawnBehindShell } from './spawn-behind-shell';
import { waitForLine } from './wait-for-line';

/** A program that prints its pid and ppid and lives until a signal. */
const REPORTER = "console.log('pid', process.pid, process.ppid); setInterval(() => undefined, 1 << 30);";

/**
 * The pid from the line `pid <pid> <ppid>`. Not parsed — a refusal, not a fallback `-1`:
 * the cleanup sends SIGKILL by these pids, and `kill(-1)` is all processes of the user.
 */
const pidsOf = (line: string): { pid: number; ppid: number } => {
  const [, pid, ppid] = line.split(' ').map(Number);
  if (pid === undefined || ppid === undefined || !Number.isSafeInteger(pid) || !Number.isSafeInteger(ppid)) {
    throw new Error(`a line without a pid: ${line}`);
  }
  return { pid, ppid };
};

const alive = async (pid: number): Promise<boolean> => {
  const info = await processInfoOf(pid);
  return info !== undefined && !info.state.startsWith('Z');
};

describe('spawnBehindShell and orphans', () => {
  const started: ShellWrappedProcess[] = [];
  const strays: number[] = [];

  afterEach(async () => {
    for (const wrapped of started.splice(0)) {
      await wrapped.close();
    }
    for (const pid of strays.splice(0)) {
      signalQuietly(pid, 'SIGKILL');
    }
  });

  const start = async (): Promise<{ wrapped: ShellWrappedProcess; pid: number; ppid: number }> => {
    const wrapped = spawnBehindShell(process.execPath, ['-e', REPORTER], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    started.push(wrapped);
    const stdout = wrapped.shell.stdout;
    if (stdout === null) {
      throw new Error('no stdout');
    }
    const { pid, ppid } = pidsOf(await waitForLine(stdout, /^pid \d+ \d+$/));
    strays.push(pid);
    return { wrapped, pid, ppid };
  };

  it('between the starter and the command there is a separate shell process (exec did not happen)', async () => {
    const { wrapped, pid, ppid } = await start();
    expect({ commandIsShell: pid === wrapped.pid, parentIsShell: ppid === wrapped.pid }).toEqual({
      commandIsShell: false,
      parentIsShell: true,
    });
    expectSameMembers(
      (await wrapped.descendants()).map((info) => info.pid),
      [pid],
    );
  });

  it('the shell is reaped, there is no snapshot: orphans is a refusal, not "no orphans"', async () => {
    const { wrapped, pid } = await start();
    wrapped.signal('SIGTERM');
    await wrapped.exited;
    await expect(wrapped.orphans()).rejects.toThrow('there is no snapshot');
    expect(await alive(pid)).toBe(true);
  });

  it('a signal only to the shell: the shell died, the command stayed an orphan — orphans finds it', async () => {
    const { wrapped, pid } = await start();
    // A snapshot before the signal: after the shell is reaped its group number can no longer be proven to be its.
    await wrapped.descendants();
    wrapped.signal('SIGTERM');
    expect(await wrapped.exited).toEqual({ code: null, signal: 'SIGTERM' });
    expect((await wrapped.orphans()).map((info) => info.pid)).toEqual([pid]);
    expect(await alive(pid)).toBe(true);
  });

  it('a signal to the group: nobody remains', async () => {
    const { wrapped, pid } = await start();
    await wrapped.descendants();
    wrapped.signalGroup('SIGTERM');
    await wrapped.exited;
    await waitGone(pid);
    expect(await wrapped.orphans()).toEqual([]);
  });

  it('close: kills the group; a repeated close — the same; the process resources are released', async () => {
    const baseline = await settledResources();
    const { wrapped, pid } = await start();
    started.pop();
    await wrapped.close();
    await waitGone(pid);
    expect(await alive(pid)).toBe(false);
    await expect(wrapped.close()).resolves.toBeUndefined();
    expect(await settledResources()).toEqual(baseline);
  });

  it('the group trap: a descendant in its own session is not visible by the group, it is visible by the snapshot', async () => {
    // The shell starts node, which starts a grandchild detached (its own session), like a runner with detached: true.
    const launcher = `const c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(
      REPORTER,
    )}], { detached: true, stdio: ['ignore', 'inherit', 'ignore'] }); c.unref(); setInterval(() => undefined, 1 << 30);`;
    const wrapped = spawnBehindShell(process.execPath, ['-e', launcher], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    started.push(wrapped);
    const stdout = wrapped.shell.stdout;
    if (stdout === null) {
      throw new Error('no stdout');
    }
    const { pid: detachedPid } = pidsOf(await waitForLine(stdout, /^pid \d+ \d+$/));
    strays.push(detachedPid);
    const snapshot = await wrapped.descendants();
    expect(snapshot.map((info) => info.pid)).toContain(detachedPid);
    wrapped.signalGroup('SIGKILL');
    await wrapped.exited;
    expect(await orphansOf(wrapped.pid)).toEqual([]);
    expect((await orphansOf(wrapped.pid, { tracked: snapshot })).map((info) => info.pid)).toEqual([
      detachedPid,
    ]);
  });

  it('close finishes off an orphan in its own session found by the descendants() snapshot', async () => {
    const launcher = `const c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(
      REPORTER,
    )}], { detached: true, stdio: ['ignore', 'inherit', 'ignore'] }); c.unref(); setInterval(() => undefined, 1 << 30);`;
    const wrapped = spawnBehindShell(process.execPath, ['-e', launcher], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    started.push(wrapped);
    const stdout = wrapped.shell.stdout;
    if (stdout === null) {
      throw new Error('no stdout');
    }
    const { pid: detachedPid } = pidsOf(await waitForLine(stdout, /^pid \d+ \d+$/));
    strays.push(detachedPid);
    const snapshot = await wrapped.descendants();
    wrapped.signal('SIGTERM');
    await wrapped.exited;
    expect((await wrapped.orphans(snapshot)).map((info) => info.pid)).toContain(detachedPid);
    await wrapped.close();
    await waitGone(detachedPid);
    expect(await wrapped.orphans(snapshot)).toEqual([]);
  });

  it('a signal only to the shell, then close: an orphan group member is finished off one by one', async () => {
    const { wrapped, pid } = await start();
    await wrapped.descendants();
    wrapped.signal('SIGTERM');
    await wrapped.exited;
    expect(await alive(pid)).toBe(true);
    await wrapped.close();
    await waitGone(pid);
    expect(await wrapped.orphans()).toEqual([]);
  });

  it('descendantsOf of a process without descendants is empty; listProcesses sees the spec itself with its parent', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1 << 30)'], {
      stdio: 'ignore',
    });
    try {
      if (child.pid === undefined) {
        throw new Error('the process did not start');
      }
      expect(await descendantsOf(child.pid)).toEqual([]);
      const self = await processInfoOf(process.pid);
      expect({ pid: self?.pid, ppid: self?.ppid }).toEqual({ pid: process.pid, ppid: process.ppid });
    } finally {
      child.kill('SIGKILL');
      await new Promise((resolve) => child.once('exit', resolve));
    }
  });
});

/** Wait until the process disappears from the table (or becomes a zombie): a kernel event, not a pause; the ceiling is the test timeout. */
const waitGone = async (pid: number): Promise<void> => {
  for (;;) {
    const info = await processInfoOf(pid);
    if (info === undefined || info.state.startsWith('Z')) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};
