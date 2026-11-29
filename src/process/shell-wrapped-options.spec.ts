import type { ChildProcess } from 'node:child_process';

import { ShellWrappedProcess } from './shell-wrapped-process';

/**
 * A typo in `killLimit` from JavaScript bypassing the types is a refusal with a text, not
 * a TypeError instead of it. The shell is a fake without a process: the options refusal
 * comes before the wrapper remembers the pid, and there will be no signal on any
 * outcome.
 */
describe('ShellWrappedProcess: a "strange" killLimit — a clear refusal', () => {
  const fakeShell = (): ChildProcess => ({ pid: 999_999, on: () => undefined }) as unknown as ChildProcess;

  it.each([
    ['without a prototype', (): unknown => Object.create(null)],
    [
      'with a throwing toString',
      (): unknown => ({
        toString: () => {
          throw new Error('toString');
        },
      }),
    ],
    [
      'with a throwing Symbol.toPrimitive',
      (): unknown => ({
        [Symbol.toPrimitive]: () => {
          throw new Error('toPrimitive');
        },
      }),
    ],
  ])('killLimit — value %s', (_label, make) => {
    expect(() => new ShellWrappedProcess(fakeShell(), { killLimit: make() as number })).toThrow(
      'killLimit must be a non-negative integer, got [object Object]',
    );
  });
});
