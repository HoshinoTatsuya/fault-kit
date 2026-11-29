import { assertNoLockOptions } from './assert-no-lock-options';
import { HeldTransaction } from './held-transaction';
import type { HolderOptions } from './holder-options.type';
import type { PgConnection } from './pg-connection.type';

/**
 * A connection in the `idle in transaction` state: BEGIN, one query, silence.
 * The isolation READ COMMITTED is set explicitly: with `default_transaction_isolation`
 * REPEATABLE READ or SERIALIZABLE (a role, a database, connection parameters) the first
 * query would take a snapshot for the whole transaction. There is no snapshot between queries,
 * so it does NOT hold the horizon (`backend_xmin` is empty — checked by a spec at
 * any default level) — `holdSnapshot` is for that. It is needed for
 * checks of `idle_in_transaction_session_timeout`, monitoring and poolers
 * that count such connections.
 */
export const idleInTransaction = async (
  connection: PgConnection,
  options: HolderOptions = {},
): Promise<HeldTransaction> => {
  assertNoLockOptions(options, 'idleInTransaction');
  return HeldTransaction.open(
    connection,
    { explicit: options.applicationName, fallback: 'fault-kit:idle-in-transaction' },
    'BEGIN ISOLATION LEVEL READ COMMITTED',
    ['SELECT 1'],
    options.timeoutMs,
  );
};
