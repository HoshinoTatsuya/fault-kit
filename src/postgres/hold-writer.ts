import { HeldTransaction } from './held-transaction';
import type { LockHoldOptions } from './lock-hold-options.type';
import { lockTargetSql } from './lock-target-sql';
import type { PgConnection } from './pg-connection.type';
import type { TableRef } from './table-ref.type';

/**
 * An open writing transaction on a table: the ROW EXCLUSIVE lock (the same one
 * any INSERT/UPDATE/DELETE takes) and an assigned transaction id. It writes no
 * rows — the holder does not need the table schema. `CREATE INDEX CONCURRENTLY` (leaving an INVALID index),
 * `ALTER TABLE`, `VACUUM FULL` wait on it and fail by
 * `lock_timeout`; it holds the horizon too (by the transaction id).
 */
export const holdWriter = async (
  connection: PgConnection,
  table: TableRef,
  options: LockHoldOptions = {},
): Promise<HeldTransaction> =>
  HeldTransaction.open(
    connection,
    { explicit: options.applicationName, fallback: 'fault-kit:writer' },
    'BEGIN ISOLATION LEVEL READ COMMITTED',
    [...lockTargetSql(table, 'ROW EXCLUSIVE', options), 'SELECT pg_catalog.pg_current_xact_id()'],
    options.timeoutMs,
  );
