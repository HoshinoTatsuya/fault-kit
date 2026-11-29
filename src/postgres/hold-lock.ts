import { valueText } from '../value-text';
import { HeldTransaction } from './held-transaction';
import type { LockHoldOptions } from './lock-hold-options.type';
import { LOCK_MODE } from './lock-mode.constant';
import type { LockMode } from './lock-mode.type';
import { lockTargetSql } from './lock-target-sql';
import type { PgConnection } from './pg-connection.type';
import type { TableRef } from './table-ref.type';

/**
 * A transaction holding `LOCK TABLE … IN <mode> MODE` until `release()`. The isolation
 * READ COMMITTED is set explicitly: a lock holder takes no snapshot and does not hold
 * the horizon at any default level. Partitions and children are locked
 * too (`only: true` — only the table itself). An unknown mode is refused before
 * connecting.
 */
export const holdLock = async (
  connection: PgConnection,
  table: TableRef,
  mode: LockMode,
  options: LockHoldOptions = {},
): Promise<HeldTransaction> => {
  if (!Object.values(LOCK_MODE).includes(mode)) {
    throw new RangeError(`unknown lock mode: ${valueText(mode)}`);
  }
  return HeldTransaction.open(
    connection,
    { explicit: options.applicationName, fallback: 'fault-kit:lock' },
    'BEGIN ISOLATION LEVEL READ COMMITTED',
    lockTargetSql(table, mode, options),
    options.timeoutMs,
  );
};
