import { type ChildProcess, spawn } from 'node:child_process';
import { ExitGuard } from './exit-guard';
import type { ExitInfo } from './exit-info.type';
import { exitOf } from './exit-of';
import { LineReader } from './line-reader';
import { signalQuietly } from './signal-quietly';
import { sigtermIgnorerCommand } from './sigterm-ignorer-command';

/**
 * A started process that ignores SIGTERM. `ready` — the handler is installed, signals
 * can be sent; `nextTerm()` — the event "one more SIGTERM arrived and was ignored":
 * after it the process is definitely alive, and the check "it was finished off with SIGKILL" does not
 * depend on pauses. If the process died earlier, `ready` and those waiting in `nextTerm()`
 * get a refusal (instead of hanging until the test timeout), `nextTerm()` after death is
 * a refusal right away. `close()` is SIGKILL and waiting for the exit. If a spec failed without calling
 * `close()`, the process is finished off on a normal exit of the spec process
 * (`ExitGuard`); an exit by the runner's SIGKILL is not intercepted.
 */
export class SigtermIgnorer implements AsyncDisposable {
  public readonly ready: Promise<void>;
  public readonly exited: Promise<ExitInfo>;
  private _terms = 0;
  private readonly _termWaiters = new Set<{ after: number; resolve(): void; reject(error: Error): void }>();
  private _closing: Promise<void> | undefined;
  private _died: Error | undefined;
  private readonly _pid: number;

  private constructor(public readonly child: ChildProcess) {
    // A spawn failure comes as an 'error' event AFTER the constructor: without a listener it would crash the spec process.
    child.on('error', () => undefined);
    const stdout = child.stdout;
    if (stdout === null || child.pid === undefined) {
      throw new Error('the process did not start');
    }
    this._pid = child.pid;
    const pid = child.pid;
    ExitGuard.killOnExit(child, () => signalQuietly(pid, 'SIGKILL'));
    this.exited = exitOf(child);
    let markReady: () => void = () => undefined;
    let failReady: (error: Error) => void = () => undefined;
    this.ready = new Promise<void>((resolve, reject) => {
      markReady = resolve;
      failReady = reject;
    });
    // A `ready` refusal after death is visible to whoever waits for it; it does not become unhandled.
    this.ready.catch(() => undefined);
    LineReader.of(stdout).onLine((line) => {
      if (line.startsWith('ready ')) {
        markReady();
      } else if (line.startsWith('term ')) {
        this._terms += 1;
        for (const waiter of this._termWaiters) {
          if (this._terms > waiter.after) {
            this._termWaiters.delete(waiter);
            waiter.resolve();
          }
        }
      }
    });
    const die = (how: string): void => {
      this._died = new Error(`process ${this._pid} exited (${how}) before the event`);
      failReady(this._died);
      for (const waiter of this._termWaiters) {
        waiter.reject(this._died);
      }
      this._termWaiters.clear();
    };
    this.exited.then(
      (info) => die(info.signal ?? `code ${info.code}`),
      (error: Error) => die(error.message),
    );
  }

  public static start(): SigtermIgnorer {
    const { command, args } = sigtermIgnorerCommand();
    return new SigtermIgnorer(spawn(command, [...args], { stdio: ['ignore', 'pipe', 'ignore'] }));
  }

  /** Taken in the constructor: there is no fallback value — `-1` for `kill()` means "all processes". */
  public get pid(): number {
    return this._pid;
  }

  /** How many SIGTERMs the process received and ignored. */
  public get terms(): number {
    return this._terms;
  }

  /** Resolves when the `terms` counter exceeds its value at the moment of the call; if the process died — a refusal. */
  public nextTerm(): Promise<void> {
    if (this._died !== undefined) {
      return Promise.reject(this._died);
    }
    const after = this._terms;
    return new Promise<void>((resolve, reject) => this._termWaiters.add({ after, resolve, reject }));
  }

  /**
   * SIGKILL and waiting for the exit. An already finished one (Node has reaped its code)
   * gets no signal: its pid may have gone to another process.
   */
  public close(): Promise<void> {
    this._closing ??= (async () => {
      if (this.child.exitCode === null && this.child.signalCode === null) {
        signalQuietly(this._pid, 'SIGKILL');
      }
      await this.exited.catch(() => undefined);
      this.child.stdout?.destroy();
    })();
    return this._closing;
  }

  public [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }
}
