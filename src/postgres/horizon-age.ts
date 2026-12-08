import type { HorizonHolder } from './horizon-holder.type';
import type { HorizonReport } from './horizon-report.type';
import type { Queryable } from './queryable.type';

/**
 * How far the VACUUM horizon of the current database has fallen behind and who holds it: CLIENT
 * connections of this database with a snapshot or a transaction id, prepared
 * transactions, replication slots. The connection of the query itself is not counted (it
 * has the snapshot of this very query). For the assertions "the holder really
 * holds" and "after release the horizon is free" — without measuring bloat.
 *
 * Server background processes (autovacuum, parallel workers, walsender)
 * hold the horizon too, but by themselves and at a random moment: the assertion
 * `{ age: 0, holders: [] }` would flake on every autovacuum pass. That is why
 * by default they are not counted; `includeBackground: true` — count them too
 * (`backendType` of the holder shows who it is).
 *
 * A role without `pg_read_all_stats` sees other connections without a type and a state
 * (`backend_type`, `state` are empty), but it does see `backend_xmin`. Such connections
 * with a role count as holders with `hidden: true`: dropping them would mean
 * saying "the horizon is free" while a connection of another role holds it.
 * Hidden replication processes (pids from `pg_stat_replication`) and processes without
 * a role are background ones, as are visible ones. A hidden holder may also turn out to be
 * a parallel worker of another role: the exact type is visible under a role with
 * `pg_read_all_stats`.
 *
 * A process without a database (`datname` empty) counts only if it is a walsender (visible
 * as `walsender`, or hidden with its pid in `pg_stat_replication`): a physical walsender with
 * hot_standby_feedback holds the horizon of every database. Other processes without a database
 * do not hold this database's data horizon: `ComputeXidHorizons` in
 * `src/backend/storage/ipc/procarray.c` (REL_18_STABLE) counts a proc for it only when
 * `proc->databaseId == MyDatabaseId` or the proc has `PROC_AFFECTS_ALL_HORIZONS`, which
 * `InitWalSender` in `src/backend/replication/walsender.c` sets only for a walsender without a
 * database. In particular a client connection that is still starting (`state = 'starting'`)
 * shows no database until its startup ends and may carry a `backend_xmin` from reading the
 * catalogs: counting it would make any connection to any database of the server a holder of
 * this one. The autovacuum launcher reads `pg_database` with a snapshot the same way.
 */
export const horizonAge = async (
  queryable: Queryable,
  options: { readonly includeBackground?: boolean } = {},
): Promise<HorizonReport> => {
  const { rows } = await queryable.query(
    `SELECT kind, id, age, application_name AS "applicationName", state, backend_type AS "backendType", hidden FROM (
       SELECT 'backend' AS kind, pid::text AS id,
              greatest(pg_catalog.age(backend_xmin), pg_catalog.age(backend_xid))::int AS age, application_name, state, backend_type,
              backend_type IS NULL AS hidden
         FROM pg_catalog.pg_stat_activity
        WHERE pid <> pg_catalog.pg_backend_pid()
          AND (backend_xmin IS NOT NULL OR backend_xid IS NOT NULL)
          AND (datname = pg_catalog.current_database()
               OR (datname IS NULL
                   AND (backend_type = 'walsender'
                        OR (backend_type IS NULL
                            AND pid IN (SELECT pid FROM pg_catalog.pg_stat_replication WHERE pid IS NOT NULL)))))
          AND ($1::boolean OR backend_type = 'client backend'
               OR (backend_type IS NULL AND usename IS NOT NULL
                   AND pid NOT IN (SELECT pid FROM pg_catalog.pg_stat_replication WHERE pid IS NOT NULL)))
       UNION ALL
       SELECT 'prepared', gid, pg_catalog.age(transaction)::int, NULL, NULL, NULL, false
         FROM pg_catalog.pg_prepared_xacts WHERE database = pg_catalog.current_database()
       UNION ALL
       SELECT 'slot', slot_name::text, greatest(pg_catalog.age(xmin), pg_catalog.age(catalog_xmin))::int, NULL, NULL, NULL, false
         FROM pg_catalog.pg_replication_slots
        WHERE (xmin IS NOT NULL OR catalog_xmin IS NOT NULL)
          AND (database IS NULL OR database = pg_catalog.current_database())
     ) holders
     ORDER BY age DESC, kind, id`,
    [options.includeBackground === true],
  );
  const holders = Object.freeze((rows as HorizonHolder[]).map((row) => Object.freeze({ ...row })));
  return Object.freeze({ age: holders[0]?.age ?? 0, holders });
};
