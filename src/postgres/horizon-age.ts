import type { HorizonHolder } from './horizon-holder.type';
import type { HorizonReport } from './horizon-report.type';
import type { Queryable } from './queryable.type';

/**
 * How far the VACUUM horizon of the current database has fallen behind and who holds it: CLIENT
 * connections of this database with a snapshot or a transaction id, prepared
 * transactions, replication slots with an `xmin`. The connection of the query itself is not counted (it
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
 *
 * A replication slot holds this database's data horizon by its `xmin`, whatever its database, and
 * never by its `catalog_xmin`. `ReplicationSlotsComputeRequiredXmin` (`src/backend/replication/slot.c`)
 * aggregates both over ALL slots of the cluster, and `ComputeXidHorizons` in
 * `src/backend/storage/ipc/procarray.c` backs up the data horizon of every database with the slots'
 * `xmin` and only the catalog and shared horizons with their `catalog_xmin` (REL_15_STABLE
 * l.1944-1963, REL_16_STABLE l.1895-1914, REL_17_STABLE and REL_18_STABLE l.1899-1918, REL_19_STABLE
 * l.1838-1857). So a physical slot (no database) with hot_standby_feedback and a slot of ANOTHER
 * database with an `xmin` are holders; a logical slot of this database with only `catalog_xmin` — the
 * usual shape of a logical slot — is not: it keeps dead rows of system catalogs and of
 * `user_catalog_table` tables of every database (`GlobalVisHorizonKindForRel`, REL_15_STABLE l.2027-2031,
 * REL_19_STABLE l.1921-1925), not of the ordinary tables this report is about. `catalog_xmin` is not
 * reported at all: it is a different horizon, and mixing it into `age` would make an assertion on an
 * ordinary table fail on a slot that does not hold it. Limit: while a logical slot is being created
 * with an exported snapshot, the server holds the data horizon by the slot's `effective_xmin`
 * (`CreateInitDecodingContext` in `src/backend/replication/logical/logical.c`, REL_18_STABLE
 * l.524-527), which the view does not show (it reads `data.xmin`, `pg_get_replication_slots` in
 * `slotfuncs.c`, REL_15_STABLE l.296-297, REL_19_STABLE l.330-331); such a slot is not counted. The
 * creating walsender holds a snapshot too and counts with `includeBackground: true` when it is in
 * this database.
 *
 * An INVALIDATED slot does not hold the horizon, although `pg_replication_slots` keeps showing
 * its `xmin`/`catalog_xmin` (copied from `slot->data` regardless of invalidation) and their age
 * only grows: `ReplicationSlotsComputeRequiredXmin` in `src/backend/replication/slot.c` skips it
 * ("invalidated slots need not apply"; REL_15_STABLE l.924-930, REL_16_STABLE l.926-931,
 * REL_17_STABLE l.1139-1144, REL_18_STABLE l.1201-1205, REL_19_STABLE l.1280-1284). Which view
 * column marks such a slot differs by version (`pg_get_replication_slots` in
 * `src/backend/replication/slotfuncs.c`), so the shape of the row picks the test (`to_jsonb` of the
 * row: a column the server lacks is an absent key, not an error):
 * - 17+ (`invalidation_reason` exists): invalidated exactly when it is not null — it is null only
 *   for `RS_INVAL_NONE` (REL_17_STABLE l.418/435, REL_18_STABLE l.420/437, REL_19_STABLE l.449/466).
 *   `wal_status` is NOT enough there: a slot invalidated as `rows_removed`, `wal_level_insufficient`
 *   or `idle_timeout` keeps its `restart_lsn` (only `RS_INVAL_WAL_REMOVED` clears it: REL_17_STABLE
 *   slot.c l.1711-1712, REL_19_STABLE l.2088-2091), and `wal_status` of an invalidated slot with a
 *   `restart_lsn` reads `unreserved`, not `lost`, while a process has it acquired (REL_17_STABLE
 *   slotfuncs.c l.364-379). Nor is `conflicting`: on 17+ it is true only for `rows_removed` and
 *   `wal_level_insufficient`.
 * - 16 (`conflicting` exists, `invalidation_reason` does not): for a logical slot `conflicting` is
 *   true for ANY invalidation cause (REL_16_STABLE slotfuncs.c l.405-413), so it is the marker. A
 *   physical slot (`conflicting` null) can be invalidated only by removed WAL (`RS_INVAL_HORIZON`
 *   and `RS_INVAL_WAL_LEVEL` apply only to logical slots, slot.c l.1436-1454), and its `wal_status`
 *   then reads `lost` (slotfuncs.c l.321-322, l.344-371). Limit: a standby may stream from such a
 *   slot again on 16 (the walsender does not refuse it and `PhysicalConfirmReceivedLocation` sets
 *   `restart_lsn` again, walsender.c l.2110-2113); while it is connected the row reads `unreserved`
 *   and nothing in the view tells it from a valid slot, so it is counted. Once disconnected it reads
 *   `lost` with a `restart_lsn`, exactly like a physical slot whose WAL is gone but which is not
 *   invalidated yet, so that short window is excluded for physical slots. A logical slot reading
 *   `lost` with `conflicting` false is not invalidated yet and is counted.
 * - 15 (neither column): a slot is invalidated exactly when `invalidated_at` is set and
 *   `restart_lsn` is not (slot.c l.924-925, set so at l.1364-1365), and the view shows exactly
 *   that as `restart_lsn` null with `wal_status = 'lost'` (slotfuncs.c l.321-322, l.372); a slot
 *   without reserved WAL has a null `restart_lsn` and a null `wal_status` and still counts.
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
       SELECT 'slot', slot_name::text, pg_catalog.age(xmin)::int, NULL, NULL, NULL, false
         FROM (SELECT s.slot_name, s.database, s.xmin, s.wal_status, s.restart_lsn,
                      pg_catalog.to_jsonb(s) AS j
                 FROM pg_catalog.pg_replication_slots s) slots
        WHERE xmin IS NOT NULL
          AND CASE
                WHEN j -> 'invalidation_reason' IS NOT NULL THEN j ->> 'invalidation_reason' IS NULL
                WHEN j -> 'conflicting' IS NOT NULL AND database IS NOT NULL THEN j ->> 'conflicting' IS DISTINCT FROM 'true'
                WHEN j -> 'conflicting' IS NOT NULL THEN wal_status IS DISTINCT FROM 'lost'
                ELSE wal_status IS DISTINCT FROM 'lost' OR restart_lsn IS NOT NULL
              END
     ) holders
     ORDER BY age DESC, kind, id`,
    [options.includeBackground === true],
  );
  const holders = Object.freeze((rows as HorizonHolder[]).map((row) => Object.freeze({ ...row })));
  return Object.freeze({ age: holders[0]?.age ?? 0, holders });
};
