import { assertNoLockOptions } from './assert-no-lock-options';
import { HeldTransaction } from './held-transaction';
import type { HolderOptions } from './holder-options.type';
import type { PgConnection } from './pg-connection.type';

/**
 * A horizon holder: a REPEATABLE READ transaction with a snapshot taken on
 * opening. While it is open, VACUUM does not remove rows that died after the snapshot
 * — this is what a long report, a forgotten transaction in a pool, a replica with
 * `hot_standby_feedback` look like. Rows deleted BEFORE the call are removed by VACUUM: the snapshot
 * no longer sees them.
 */
export const holdSnapshot = async (
  connection: PgConnection,
  options: HolderOptions = {},
): Promise<HeldTransaction> => {
  assertNoLockOptions(options, 'holdSnapshot');
  return HeldTransaction.open(
    connection,
    { explicit: options.applicationName, fallback: 'fault-kit:snapshot' },
    'BEGIN ISOLATION LEVEL REPEATABLE READ',
    ['SELECT 1'],
    options.timeoutMs,
  );
};
