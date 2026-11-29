import { valueText } from '../value-text';
import { holderTimeoutMs } from './holder-timeout-ms';
import type { LockHoldOptions } from './lock-hold-options.type';
import { lockTimeoutSql } from './lock-timeout-sql';
import type { TableRef } from './table-ref.type';
import { tableSql } from './table-sql';

/**
 * `SET LOCAL lock_timeout` and `LOCK TABLE [ONLY] … IN <mode> MODE` from the options of
 * a lock holder. Without `lockTimeoutMs` — 5000, but no more than half of
 * `timeoutMs` (less than 1 ms — 0, without its own ceiling); when set explicitly it must
 * be less than `timeoutMs`.
 */
export const lockTargetSql = (table: TableRef, mode: string, options: LockHoldOptions): readonly string[] => {
  if (options.only !== undefined && typeof options.only !== 'boolean') {
    throw new TypeError(`only must be true or false, got ${valueText(options.only)}`);
  }
  const timeoutMs = holderTimeoutMs(options.timeoutMs);
  // The default is derived from the holder's ceiling: a given timeoutMs of 3000 must not break on the default of 5000.
  const lockTimeoutMs = options.lockTimeoutMs ?? Math.min(5000, Math.floor(timeoutMs / 2));
  // The shape comes before the comparison: the comparison coerces the value to a number and would throw TypeError on a value without a prototype.
  const lockTimeout = lockTimeoutSql(lockTimeoutMs);
  if (lockTimeoutMs > 0 && lockTimeoutMs >= timeoutMs) {
    throw new RangeError(
      `lockTimeoutMs (${lockTimeoutMs}) is not less than timeoutMs (${timeoutMs}): the holder would fail by the overall ceiling before lock_timeout`,
    );
  }
  return [
    lockTimeout,
    `LOCK TABLE ${options.only === true ? 'ONLY ' : ''}${tableSql(table)} IN ${mode} MODE`,
  ];
};
