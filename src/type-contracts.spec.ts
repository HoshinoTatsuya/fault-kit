import type { BackendFilter } from './postgres/backend-filter.type';
import type { HolderOptions } from './postgres/holder-options.type';
import type { LockHoldOptions } from './postgres/lock-hold-options.type';
import type { RedisClientFilter } from './redis/redis-client-filter.type';

/**
 * Type refusals: checked by `pnpm typecheck` (tsc over all src files), not by
 * this jest run — ts-jest does not check types here. An unused
 * `@ts-expect-error` directive is a compilation error: a removed type restriction
 * fails typecheck.
 */
const typeContracts = (lockOptions: LockHoldOptions): unknown[] => {
  // @ts-expect-error an empty connection filter does not mean "all"
  const emptyBackend: BackendFilter = {};
  // @ts-expect-error database and anyDatabase together contradict each other
  const both: BackendFilter = { database: 'x', anyDatabase: true };
  // @ts-expect-error anyDatabase without a condition is an empty filter too
  const scopeOnly: BackendFilter = { anyDatabase: true };
  // @ts-expect-error an empty client filter does not mean "all"
  const emptyRedis: RedisClientFilter = {};
  // @ts-expect-error the options of a lock holder are not passed to a holder without a lock
  const lockToPlain: HolderOptions = lockOptions;
  const fine: [BackendFilter, BackendFilter, RedisClientFilter, HolderOptions] = [
    { pid: 1 },
    { applicationName: 'worker', anyDatabase: true },
    { ip: '::1' },
    { timeoutMs: 1000 },
  ];
  return [emptyBackend, both, scopeOnly, emptyRedis, lockToPlain, fine];
};

describe('type contracts', () => {
  it('the file compiles with tsc (pnpm typecheck); here — only existence', () => {
    expect(typeof typeContracts).toBe('function');
  });
});
