import type { ChildProcess } from 'node:child_process';
import { descendantsIn } from './descendants-in';
import { ExitGuard } from './exit-guard';
import type { ExitInfo } from './exit-info.type';
import { exitOf } from './exit-of';
import { isReaped } from './is-reaped';
import { isZombie } from './is-zombie';
import { killLimitOf } from './kill-limit-of';
import { listProcesses } from './list-processes';
import { orphansOf } from './orphans-of';
import type { ProcessInfo } from './process-info.type';
import { sameProcess } from './same-process';
import { signalQuietly } from './signal-quietly';
import { strayVictims } from './stray-victims';

/**
 * A command behind a shell without `exec` (see `spawnBehindShell`). The shell is the leader
 * of its process group: `signal()` hits only it (like a runner that sends a
 * signal to its direct child — a defect), `signalGroup()` — the whole group (like
 * a correct runner). After Node has reaped the shell's exit code, its
 * pid and group number may go to other processes: `signal()` and
 * `signalGroup()` then send nothing and return `false`.
 *
 * `close()` is cleanup without hitting others:
 * 1. while the shell is not reaped — a snapshot of descendants and SIGKILL to the group and to the
 *    shell itself (the numbers are reserved for it, the addressee is definitely ours);
 * 2. a fresh process table and a one-by-one SIGKILL to those that BY IT
 *    match (pid, start time, command) a descendant or a group member
 *    from any snapshot of this wrapper (`descendants()` and the snapshot of step 1), and while
 *    the shell is not reaped — to all group members as well; this also finishes off orphans
 *    that went into their own session;
 * 3. a selection that touches the spec process or its ancestors, or more victims than
 *    `killLimit` (64 by default) — a refusal without one-by-one signals.
 * Then waiting for the shell to exit and closing the stdio pipes.
 *
 * If a spec failed without calling `close()`, on a normal exit of the spec process the group
 * and the shell, if not yet reaped, get SIGKILL (`ExitGuard`); processes outside the
 * group and an exit by the runner's SIGKILL are not cleaned up this way.
 */
export class ShellWrappedProcess implements AsyncDisposable {
  public readonly exited: Promise<ExitInfo>;
  /**
   * The shell pid = the id of its process group. Taken in the constructor: there is no fallback
   * value — `-1` for `kill()` means "all processes of the user".
   */
  public readonly pid: number;
  private readonly _known: ProcessInfo[] = [];
  private readonly _killLimit: number;
  private _closing: Promise<void> | undefined;

  public constructor(
    public readonly shell: ChildProcess,
    options: { readonly killLimit?: number } = {},
  ) {
    // A spawn failure comes as an 'error' event AFTER the constructor: without a listener it would crash the spec process.
    shell.on('error', () => undefined);
    if (shell.pid === undefined) {
      throw new Error('the shell did not start: no pid');
    }
    this._killLimit = killLimitOf(options.killLimit);
    this.pid = shell.pid;
    const pid = shell.pid;
    ExitGuard.killOnExit(shell, () => {
      // Each signal separately: a refusal for the group (EPERM) does not cancel the signal to the shell itself.
      for (const target of [-pid, pid]) {
        try {
          signalQuietly(target, 'SIGKILL');
        } catch {
          // Cleanup on exit does not fail the exit; what remains will be found by orphansOf.
        }
      }
    });
    this.exited = exitOf(shell);
    this.exited.catch(() => undefined);
  }

  /** A signal only to the shell; if the shell is already reaped — `false` without a signal. */
  public signal(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    return !isReaped(this.shell) && signalQuietly(this.pid, signal);
  }

  /** A signal to the shell's whole process group; if the shell is already reaped — `false` without a signal (see `close()`). */
  public signalGroup(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    return !isReaped(this.shell) && signalQuietly(-this.pid, signal);
  }

  /**
   * The shell's live descendants now — a snapshot for `orphans()` after it exits;
   * `close()` finishes them off too. It is taken while the shell is not reaped:
   * the descendants of a reaped one belong to someone else already, and the request is refused. With the same
   * table read the wrapper also remembers the live members of its group: after
   * the shell is reaped the group number can no longer be proven to be its.
   */
  public async descendants(): Promise<readonly ProcessInfo[]> {
    if (isReaped(this.shell)) {
      throw new Error(
        `shell ${this.pid} has already exited: a descendant snapshot is taken while the tree is running`,
      );
    }
    return this._snapshot();
  }

  /**
   * What is alive from the shell's group (while it is not reaped) and from the snapshots:
   * the passed `tracked` and the one remembered by the wrapper (`descendants()`).
   * The shell is reaped and there is no snapshot — a refusal (see `orphansOf`).
   */
  public orphans(tracked?: readonly ProcessInfo[]): Promise<readonly ProcessInfo[]> {
    return orphansOf(this.pid, {
      tracked: [...(tracked ?? []), ...this._known],
      exited: () => isReaped(this.shell),
    });
  }

  public close(): Promise<void> {
    this._closing ??= this._close();
    return this._closing;
  }

  public [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }

  private async _close(): Promise<void> {
    let shellDone = isReaped(this.shell);
    try {
      if (!shellDone) {
        await this._snapshot().catch(() => []);
        if (!isReaped(this.shell)) {
          signalQuietly(-this.pid, 'SIGKILL');
          signalQuietly(this.pid, 'SIGKILL');
        }
        shellDone = true;
      }
      // Whether the shell is reaped — AFTER the table is taken, in the same tick as the selection and
      // the signals: reading is asynchronous, and a reap in the middle of it would free the group number
      // (a foreign leader with its own members in this same table could have taken it). Not
      // reaped after the read — means it was not reaped during it either.
      const table = await listProcesses();
      const victims = strayVictims(table, {
        group: this.pid,
        shellReaped: isReaped(this.shell),
        known: this._known,
        limit: this._killLimit,
      });
      // A refusal on one victim (EPERM: a foreign setuid descendant) does not leave the others alive.
      const refused: string[] = [];
      for (const victim of victims) {
        try {
          signalQuietly(victim.pid, 'SIGKILL');
        } catch (error) {
          refused.push(`${victim.pid}: ${(error as Error).message}`);
        }
      }
      if (refused.length > 0) {
        throw new Error(`cleanup did not kill ${refused.length} of ${victims.length}: ${refused.join('; ')}`);
      }
    } finally {
      // Wait for the exit only if it will definitely come (the shell got SIGKILL or has already exited).
      if (shellDone) {
        await this.exited.catch(() => undefined);
      }
      for (const stream of [this.shell.stdin, this.shell.stdout, this.shell.stderr]) {
        stream?.destroy();
      }
    }
  }

  /** Descendants and group members from one table read; remembered only if the shell is still not reaped. */
  private async _snapshot(): Promise<readonly ProcessInfo[]> {
    const table = await listProcesses();
    const found = descendantsIn(table, this.pid);
    if (!isReaped(this.shell)) {
      this._remember(found);
      this._remember(
        table.filter((info) => info.pgid === this.pid && info.pid !== this.pid && !isZombie(info)),
      );
    }
    return found;
  }

  private _remember(found: readonly ProcessInfo[]): void {
    for (const info of found) {
      if (!this._known.some((seen) => sameProcess(seen, info))) {
        this._known.push(info);
      }
    }
  }
}
