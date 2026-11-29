/**
 * Who holds the VACUUM horizon: a connection (`id` — the pid), a prepared
 * transaction (`id` — the gid) or a replication slot (`id` — the slot name). `age` is
 * how many transaction ids have passed since the held one.
 */
export interface HorizonHolder {
  readonly kind: 'backend' | 'prepared' | 'slot';
  readonly id: string;
  readonly age: number;
  readonly applicationName: string | null;
  readonly state: string | null;
  /** `pg_stat_activity.backend_type` of the connection (`client backend`, `autovacuum worker`, …); `null` for the others. */
  readonly backendType: string | null;
  /**
   * The caller's role does not see the connection's type and state (no `pg_read_all_stats`,
   * a connection of another role): `backendType` and `state` are `null`, the holder
   * is counted by the visible `backend_xmin`. For prepared transactions and slots
   * — `false`.
   */
  readonly hidden: boolean;
}
