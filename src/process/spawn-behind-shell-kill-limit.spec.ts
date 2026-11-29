import { spawn } from 'node:child_process';

import { spawnBehindShell } from './spawn-behind-shell';

// A property of a built-in module cannot be redefined by a spy: the real spawn behind a jest.fn.
jest.mock('node:child_process', () => {
  const actual = jest.requireActual<typeof import('node:child_process')>('node:child_process');
  return { ...actual, spawn: jest.fn(actual.spawn) };
});
const spawned = jest.mocked(spawn);

/**
 * An invalid `killLimit` is refused BEFORE the shell starts. Previously the shell was already running as
 * the leader of a new group and executing the command, and the refusal came from the wrapper's
 * constructor: the caller got an exception, while the shell and its command stayed
 * alive without a single reference to them — an orphan nobody would clean up.
 */
describe('spawnBehindShell: the options are checked before the start', () => {
  beforeEach(() => spawned.mockClear());

  it('CONTROL: a valid killLimit — the shell starts exactly once (the spy intercepts spawn)', async () => {
    const wrapped = spawnBehindShell('true', [], { killLimit: 8 });

    expect(spawned).toHaveBeenCalledTimes(1);
    await wrapped.close();
  });

  it.each([
    ['negative', -1],
    ['fractional', 1.5],
    ['without a prototype', Object.create(null) as unknown],
  ])('killLimit %s — a RangeError, and the shell is not started', (_label, killLimit) => {
    expect(() => spawnBehindShell('true', [], { killLimit: killLimit as number })).toThrow(
      new RangeError(
        `killLimit must be a non-negative integer, got ${typeof killLimit === 'number' ? killLimit : '[object Object]'}`,
      ),
    );
    expect(spawned).not.toHaveBeenCalled();
  });
});
