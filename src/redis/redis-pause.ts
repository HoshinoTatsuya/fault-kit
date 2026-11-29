import { assertPauseArgs } from './assert-pause-args';
import type { RedisCommander } from './redis-commander.type';
import type { RedisPauseMode } from './redis-pause-mode.type';

/**
 * A pause set on the server. `unpause()` is `CLIENT UNPAUSE`: in the `write`
 * mode it lifts the pause right away, in the `all` mode the command itself waits until the end of the
 * pause (that is how Redis works) and resolves when the pause has expired: the wait is
 * bounded by the pause duration on the server, not by our own timer. A repeated
 * call gives the same result. The constructor checks the mode and the duration.
 */
export class RedisPause implements AsyncDisposable {
  private _unpaused: Promise<void> | undefined;

  public constructor(
    private readonly _admin: RedisCommander,
    public readonly mode: RedisPauseMode,
    public readonly ms: number,
  ) {
    assertPauseArgs(ms, mode);
  }

  public unpause(): Promise<void> {
    this._unpaused ??= this._admin.call('CLIENT', 'UNPAUSE').then(() => undefined);
    return this._unpaused;
  }

  public [Symbol.asyncDispose](): Promise<void> {
    return this.unpause();
  }
}
