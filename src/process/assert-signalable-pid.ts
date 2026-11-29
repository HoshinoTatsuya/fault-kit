/**
 * A pid a signal can be sent by: an integer with an absolute value greater than 1 (a negative one is
 * a process group). Everything else is refused BEFORE `process.kill`, not "no process":
 * for `kill()` these values do not mean "nobody".
 *
 * - `-1` — ALL processes the caller may send a signal to. On 16.11.2026
 *   the sentinel `child.pid ?? -1` under a `??`→`&&` mutant closed all the user's
 *   applications (`process.kill(-1, 'SIGTERM')`), including VPN and Docker;
 * - `0` — the own process group (that is, the test itself and its runner);
 * - `1` / `-1` as a group — init/launchd;
 * - not an integer: `process.kill(NaN)` throws, but later and with a foreign text.
 *
 * The check stands right before the call: a guard that checks the SOURCE of the pid
 * rather than the value is bypassed by the next source.
 */
export const assertSignalablePid = (pid: number): void => {
  if (!Number.isSafeInteger(pid) || Math.abs(pid) <= 1) {
    throw new RangeError(`pid ${String(pid)} does not address one process or group: no signal was sent`);
  }
};
