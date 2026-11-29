/**
 * The `terminateBackends` connection selection conditions; they are combined with AND.
 * Strings are non-empty: an empty `applicationName` would match all
 * connections without a name (node-pg leaves it empty by default).
 */
export interface BackendConditions {
  readonly pid?: number | readonly number[];
  readonly applicationName?: string;
  readonly user?: string;
  readonly database?: string;
  /** The state `pg_stat_activity.state`: `idle`, `active`, `idle in transaction` and others. */
  readonly state?: string;
}
