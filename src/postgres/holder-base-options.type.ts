/**
 * Options of any holder. `applicationName` — so that the holder is visible in
 * `pg_stat_activity` and can be terminated by `terminateBackends`; by default
 * — the name from the connection settings (the connection string, `application_name`,
 * `PGAPPNAME`), and if it is empty there — `fault-kit:<what it holds>`. `timeoutMs` is
 * the ceiling of opening (connecting and all queries) and releasing (ROLLBACK and
 * closing): a holder behind a frozen proxy or in front of an unavailable server
 * refuses instead of hanging until the test timeout. 10 000 by default, no more than
 * 2 147 483 647 (the Node timer ceiling).
 */
export interface HolderBaseOptions {
  readonly applicationName?: string;
  readonly timeoutMs?: number;
}
