import { type ChildProcess, spawn } from 'node:child_process';

import { expectPendingThrough } from '../assert/expect-pending-through';
import { settledResources } from '../testing/settled-resources';
import { processInfoOf } from './process-info-of';
import { signalQuietly } from './signal-quietly';
import { SigtermIgnorer } from './sigterm-ignorer';
import { sigtermIgnorerCommand } from './sigterm-ignorer-command';
import { spawnBehindShell } from './spawn-behind-shell';
import { waitForLine } from './wait-for-line';

describe('a process that ignores SIGTERM', () => {
  it('SIGTERM arrived (an event) and did not end the process; SIGKILL — ended it', async () => {
    await using ignorer = SigtermIgnorer.start();
    await ignorer.ready;
    for (let round = 1; round <= 2; round += 1) {
      const term = ignorer.nextTerm();
      signalQuietly(ignorer.pid, 'SIGTERM');
      await expectPendingThrough(ignorer.exited, term, 'an exit after SIGTERM');
      expect(ignorer.terms).toBe(round);
    }
    expect((await processInfoOf(ignorer.pid))?.state.startsWith('Z')).toBe(false);
    await ignorer.close();
    expect(await ignorer.exited).toEqual({ code: null, signal: 'SIGKILL' });
  });

  it('behind a shell: SIGTERM to the whole group kills the shell, and the ignoring one stays an orphan', async () => {
    const { command, args } = sigtermIgnorerCommand();
    await using wrapped = spawnBehindShell(command, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    const stdout = wrapped.shell.stdout;
    if (stdout === null) {
      throw new Error('no stdout');
    }
    const pid = Number((await waitForLine(stdout, /^ready \d+$/)).split(' ')[1]);
    try {
      await wrapped.descendants();
      const term = waitForLine(stdout, `term ${pid}`);
      wrapped.signalGroup('SIGTERM');
      await term;
      expect(await wrapped.exited).toEqual({ code: null, signal: 'SIGTERM' });
      expect((await wrapped.orphans()).map((info) => info.pid)).toEqual([pid]);
    } finally {
      // The orphan ignores SIGTERM and has left the shell's group: close() does not
      // finish it off. Without this the run left live processes (16.11.2026 — three).
      signalQuietly(pid, 'SIGKILL');
    }
  });

  it('close releases the process and the pipes', async () => {
    const baseline = await settledResources();
    const ignorer = SigtermIgnorer.start();
    await ignorer.ready;
    await ignorer.close();
    expect(await settledResources()).toEqual(baseline);
  });

  it('the process died: a waiting nextTerm and a new nextTerm — a refusal, not an eternal wait', async () => {
    const ignorer = SigtermIgnorer.start();
    try {
      await ignorer.ready;
      const term = ignorer.nextTerm();
      signalQuietly(ignorer.pid, 'SIGKILL');
      await expect(term).rejects.toThrow(`process ${ignorer.pid} exited (SIGKILL)`);
      await expect(ignorer.nextTerm()).rejects.toThrow('before the event');
    } finally {
      await ignorer.close();
    }
  });

  it('the process died before being ready — ready is rejected with the exit code', async () => {
    const create = SigtermIgnorer as unknown as new (child: ChildProcess) => SigtermIgnorer;
    const ignorer = new create(
      spawn(process.execPath, ['-e', 'process.exit(3)'], { stdio: ['ignore', 'pipe', 'ignore'] }),
    );
    await expect(ignorer.ready).rejects.toThrow(`process ${ignorer.pid} exited (code 3) before the event`);
    await ignorer.close();
  });
});
