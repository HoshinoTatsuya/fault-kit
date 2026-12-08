import { Client } from 'pg';

import { freshDatabase } from '../testing/fresh-database';
import { holdSnapshot } from './hold-snapshot';
import { horizonAge } from './horizon-age';
import type { HorizonReport } from './horizon-report.type';
import type { Queryable } from './queryable.type';

/**
 * With `includeBackground: true` the report is built from the REAL `pg_stat_activity` too, and
 * the server's own background processes hold the horizon at moments the test does not control:
 * an autovacuum worker may visit the test's fresh database right then. An exact list of holders
 * would flake on it. So the report is split: a real background process of the server (a visible
 * connection, not a client backend, not one of the substituted pids) is dropped; everything
 * else — the substituted rows, every client backend, every hidden connection, prepared
 * transactions and slots — is returned (sorted ids) for an EXACT comparison. The default mode
 * does not count background processes, so its assertions stay exact without this helper.
 */
const controlledHolderIds = (report: HorizonReport, substituted: readonly string[]): string[] =>
  report.holders
    .filter(
      (holder) =>
        !(
          holder.kind === 'backend' &&
          !holder.hidden &&
          holder.backendType !== null &&
          holder.backendType !== 'client backend' &&
          !substituted.includes(holder.id)
        ),
    )
    .map((holder) => holder.id)
    .sort();

describe('controlledHolderIds (the spec helper itself)', () => {
  const row = (
    id: string,
    backendType: string | null,
    extra: Partial<HorizonReport['holders'][number]> = {},
  ) => ({
    kind: 'backend' as const,
    id,
    age: 1,
    applicationName: '',
    state: null,
    backendType,
    hidden: backendType === null,
    ...extra,
  });

  it('drops only a real visible background process; keeps substituted pids, client backends, hidden connections, prepared transactions and slots', () => {
    const report: HorizonReport = {
      age: 1,
      holders: [
        row('101', 'autovacuum worker'),
        row('102', 'walsender'),
        row('103', 'client backend'),
        row('104', null),
        row('999', 'autovacuum worker'),
        row('tx', null, { kind: 'prepared', hidden: false }),
        row('slot', null, { kind: 'slot', hidden: false }),
      ],
    };
    expect(controlledHolderIds(report, ['999'])).toEqual(['103', '104', '999', 'slot', 'tx']);
  });
});

/**
 * A background horizon holder (autovacuum) appears at a random moment —
 * that is why it is substituted: a temporary view on top of the real
 * `pg_stat_activity` adds an autovacuum worker row with a snapshot, and
 * a query wrapper redirects `pg_catalog.pg_stat_activity` to it. Everything
 * else is the real server.
 */
describe('horizonAge: background processes', () => {
  let db: Awaited<ReturnType<typeof freshDatabase>>;
  let client: Client;
  let withAutovacuum: Queryable;

  beforeAll(async () => {
    db = await freshDatabase();
    client = new Client({ connectionString: db.url });
    await client.connect();
    await client.query(`CREATE TEMP VIEW activity_with_autovacuum AS
      SELECT pid, backend_xmin, backend_xid, application_name, state, datname, backend_type, usename FROM pg_catalog.pg_stat_activity
      UNION ALL
      SELECT 999999, (pg_catalog.pg_snapshot_xmin(pg_catalog.pg_current_snapshot())::text)::xid, NULL::xid, '', 'active',
             pg_catalog.current_database(), 'autovacuum worker', NULL::name`);
    withAutovacuum = {
      query: (text, values) =>
        client.query(
          text.replaceAll('pg_catalog.pg_stat_activity', 'pg_temp.activity_with_autovacuum'),
          values,
        ),
    };
  });

  afterAll(async () => {
    await client.end();
    await db.drop();
  });

  it('autovacuum with a snapshot does not count as a holder by default; includeBackground — it counts', async () => {
    expect(await horizonAge(withAutovacuum)).toEqual({ age: 0, holders: [] });
    const all = await horizonAge(withAutovacuum, { includeBackground: true });
    expect(controlledHolderIds(all, ['999999'])).toEqual(['999999']);
    expect(all.holders.find((holder) => holder.id === '999999')).toMatchObject({
      backendType: 'autovacuum worker',
      hidden: false,
    });
  });

  it('a client holder is visible with the type client backend', async () => {
    await using held = await holdSnapshot(db.url);
    const report = await horizonAge(client);
    expect(report.holders.map((holder) => ({ id: holder.id, backendType: holder.backendType }))).toEqual([
      { id: String(held.pid), backendType: 'client backend' },
    ]);
  });

  it('system views come from pg_catalog with any search_path', async () => {
    await using held = await holdSnapshot(db.url);
    const hijacked = new Client({ connectionString: db.url });
    await hijacked.connect();
    try {
      await hijacked.query('CREATE SCHEMA IF NOT EXISTS shadow');
      await hijacked.query(
        'CREATE OR REPLACE VIEW shadow.pg_stat_activity AS SELECT * FROM pg_catalog.pg_stat_activity WHERE false',
      );
      await hijacked.query('SET search_path = shadow, pg_catalog');
      expect((await horizonAge(hijacked)).holders.map((holder) => holder.id)).toEqual([String(held.pid)]);
    } finally {
      await hijacked.end();
    }
  });
});

/**
 * Rows without a database (`datname` empty) are substituted the same way: a temporary view on
 * top of the real `pg_stat_activity` adds them with a snapshot, a second one on top of the real
 * `pg_stat_replication` adds the pid of a hidden walsender. The forbidden rows are what a server
 * shows while connections to other databases start: a client backend in `state = 'starting'`
 * has no database yet and may carry a `backend_xmin` (seen on 19.0 in CI). A real holder of this
 * database comes from `holdSnapshot`.
 */
describe('horizonAge: processes without a database', () => {
  const STARTING_CLIENT = '999901';
  const STARTING_HIDDEN = '999902';
  const HIDDEN_WITH_ROLE = '999903';
  const LAUNCHER = '999904';
  const WALSENDER = '999905';
  const HIDDEN_WALSENDER = '999906';

  let db: Awaited<ReturnType<typeof freshDatabase>>;
  let client: Client;
  let substituted: Queryable;

  beforeAll(async () => {
    db = await freshDatabase();
    client = new Client({ connectionString: db.url });
    await client.connect();
    const xmin = '(pg_catalog.pg_snapshot_xmin(pg_catalog.pg_current_snapshot())::text)::xid';
    await client.query(`CREATE TEMP VIEW activity_without_database AS
      SELECT pid, backend_xmin, backend_xid, application_name, state, datname, backend_type, usename FROM pg_catalog.pg_stat_activity
      UNION ALL SELECT ${STARTING_CLIENT}, ${xmin}, NULL::xid, '', 'starting', NULL::name, 'client backend', NULL::name
      UNION ALL SELECT ${STARTING_HIDDEN}, ${xmin}, NULL::xid, '', NULL, NULL::name, NULL, NULL::name
      UNION ALL SELECT ${HIDDEN_WITH_ROLE}, ${xmin}, NULL::xid, '', NULL, NULL::name, NULL, 'someone'::name
      UNION ALL SELECT ${LAUNCHER}, ${xmin}, NULL::xid, '', NULL, NULL::name, 'autovacuum launcher', NULL::name
      UNION ALL SELECT ${WALSENDER}, ${xmin}, NULL::xid, '', 'active', NULL::name, 'walsender', 'replicator'::name
      UNION ALL SELECT ${HIDDEN_WALSENDER}, ${xmin}, NULL::xid, '', NULL, NULL::name, NULL, 'replicator'::name`);
    await client.query(`CREATE TEMP VIEW replication_with_hidden AS
      SELECT pid FROM pg_catalog.pg_stat_replication UNION ALL SELECT ${HIDDEN_WALSENDER}`);
    substituted = {
      query: (text, values) =>
        client.query(
          text
            .replaceAll('pg_catalog.pg_stat_activity', 'pg_temp.activity_without_database')
            .replaceAll('pg_catalog.pg_stat_replication', 'pg_temp.replication_with_hidden'),
          values,
        ),
    };
  });

  afterAll(async () => {
    await client.end();
    await db.drop();
  });

  const SUBSTITUTED = [
    STARTING_CLIENT,
    STARTING_HIDDEN,
    HIDDEN_WITH_ROLE,
    LAUNCHER,
    WALSENDER,
    HIDDEN_WALSENDER,
  ];
  const backgroundTolerant = (report: HorizonReport): string[] => controlledHolderIds(report, SUBSTITUTED);

  it('the substitution is in place: every fixture row has no database and a snapshot, the hidden walsender is in pg_stat_replication', async () => {
    const activity = await substituted.query(
      `SELECT pid::text AS id FROM pg_catalog.pg_stat_activity
        WHERE pid >= 999901 AND datname IS NULL AND backend_xmin IS NOT NULL ORDER BY 1`,
    );
    expect((activity.rows as Array<{ id: string }>).map((row) => row.id)).toEqual([
      STARTING_CLIENT,
      STARTING_HIDDEN,
      HIDDEN_WITH_ROLE,
      LAUNCHER,
      WALSENDER,
      HIDDEN_WALSENDER,
    ]);
    const replication = await substituted.query(
      'SELECT pid::text AS id FROM pg_catalog.pg_stat_replication WHERE pid >= 999901',
    );
    expect(replication.rows).toEqual([{ id: HIDDEN_WALSENDER }]);
  });

  it('by default only the real holder of this database counts: no starting client, no hidden process without a database', async () => {
    await using held = await holdSnapshot(db.url);
    // Exact: background processes are not counted by default, so nothing here is tolerated.
    expect((await horizonAge(substituted)).holders.map((holder) => holder.id)).toEqual([String(held.pid)]);
  });

  it('includeBackground adds the walsenders without a database (visible and hidden), not the starting connections or the launcher', async () => {
    await using held = await holdSnapshot(db.url);
    const report = await horizonAge(substituted, { includeBackground: true });
    expect(backgroundTolerant(report)).toEqual([String(held.pid), WALSENDER, HIDDEN_WALSENDER].sort());
    expect(report.holders.find((holder) => holder.id === WALSENDER)).toMatchObject({
      backendType: 'walsender',
      hidden: false,
    });
    expect(report.holders.find((holder) => holder.id === HIDDEN_WALSENDER)).toMatchObject({
      backendType: null,
      hidden: true,
    });
    for (const forbidden of [STARTING_CLIENT, STARTING_HIDDEN, HIDDEN_WITH_ROLE, LAUNCHER]) {
      expect(report.holders.map((holder) => holder.id)).not.toContain(forbidden);
    }
  });
});

/**
 * Invalidated slots are substituted: making a real one needs WAL removal past `max_slot_wal_keep_size`
 * or a standby, and the view shows the slot by a different column on each version. So
 * `pg_catalog.pg_replication_slots` is redirected to a temporary view with fixture rows in the shape of
 * each version: 15 (neither `conflicting` nor `invalidation_reason`), 16 (`conflicting`), 17+
 * (`conflicting` and `invalidation_reason`). Each shape has a valid slot that counts and invalidated
 * slots that do not, including the rows where a weaker marker would decide wrongly: on 16+ an
 * invalidated slot acquired by a process reads `wal_status = 'unreserved'`, on 17+ `conflicting` is
 * false for `wal_removed` and null for a physical slot. The real view's shape is asserted against the
 * server version, so the fixtures follow what the server shows. Every invalidation fixture slot has an
 * `xmin` (a logical one too), so it is the marker and not a missing `xmin` that drops it. A separate view
 * (`slots_scope`) holds the rows that decide WHICH slots hold this database's data horizon: a logical
 * slot of this database with only `catalog_xmin` (the usual logical shape; not a holder), a physical slot
 * with `xmin` (a holder) and a slot of another database with `xmin` (a holder; the view rarely shows a
 * logical slot so, but the server applies any slot's `xmin` to every database, and the rule is what is
 * asserted).
 */
describe('horizonAge: replication slots (scope and invalidation)', () => {
  let db: Awaited<ReturnType<typeof freshDatabase>>;
  let client: Client;

  const xmin = '(pg_catalog.pg_snapshot_xmin(pg_catalog.pg_current_snapshot())::text)::xid';
  const here = 'pg_catalog.current_database()';

  beforeAll(async () => {
    db = await freshDatabase();
    client = new Client({ connectionString: db.url });
    await client.connect();
    // slot_name, database, xmin, catalog_xmin, wal_status, restart_lsn
    await client.query(`CREATE TEMP VIEW slots_15 AS
      SELECT * FROM (VALUES
        ('valid', NULL::name, ${xmin}, NULL::xid, 'reserved', '0/1'::pg_lsn),
        ('no-wal-reserved', NULL::name, ${xmin}, NULL::xid, NULL, NULL::pg_lsn),
        ('lost-with-restart-lsn', NULL::name, ${xmin}, NULL::xid, 'lost', '0/1'::pg_lsn),
        ('invalidated', NULL::name, ${xmin}, NULL::xid, 'lost', NULL::pg_lsn),
        ('invalidated-logical', ${here}, ${xmin}, ${xmin}, 'lost', NULL::pg_lsn)
      ) AS v(slot_name, database, xmin, catalog_xmin, wal_status, restart_lsn)`);
    // + conflicting (null for a physical slot)
    await client.query(`CREATE TEMP VIEW slots_16 AS
      SELECT * FROM (VALUES
        ('valid-logical', ${here}, ${xmin}, ${xmin}, 'reserved', '0/1'::pg_lsn, false),
        ('valid-physical', NULL::name, ${xmin}, NULL::xid, 'reserved', '0/1'::pg_lsn, NULL::boolean),
        ('rows-removed-acquired', ${here}, ${xmin}, ${xmin}, 'unreserved', '0/1'::pg_lsn, true),
        ('wal-removed-logical', ${here}, ${xmin}, ${xmin}, 'lost', NULL::pg_lsn, true),
        ('wal-removed-physical', NULL::name, ${xmin}, NULL::xid, 'lost', NULL::pg_lsn, NULL::boolean),
        ('wal-removed-physical-restarted', NULL::name, ${xmin}, NULL::xid, 'lost', '0/1'::pg_lsn, NULL::boolean),
        ('wal-gone-not-invalidated-logical', ${here}, ${xmin}, ${xmin}, 'lost', '0/1'::pg_lsn, false)
      ) AS v(slot_name, database, xmin, catalog_xmin, wal_status, restart_lsn, conflicting)`);
    // + conflicting, invalidation_reason
    await client.query(`CREATE TEMP VIEW slots_17 AS
      SELECT * FROM (VALUES
        ('valid-logical', ${here}, ${xmin}, ${xmin}, 'reserved', '0/1'::pg_lsn, false, NULL::text),
        ('valid-physical', NULL::name, ${xmin}, NULL::xid, 'unreserved', '0/1'::pg_lsn, NULL::boolean, NULL::text),
        ('rows-removed-acquired', ${here}, ${xmin}, ${xmin}, 'unreserved', '0/1'::pg_lsn, true, 'rows_removed'),
        ('wal-removed-logical', ${here}, ${xmin}, ${xmin}, 'lost', NULL::pg_lsn, false, 'wal_removed'),
        ('idle-timeout-physical-acquired', NULL::name, ${xmin}, NULL::xid, 'unreserved', '0/1'::pg_lsn, NULL::boolean, 'idle_timeout'),
        ('wal-gone-not-invalidated-physical', NULL::name, ${xmin}, NULL::xid, 'lost', '0/1'::pg_lsn, NULL::boolean, NULL::text)
      ) AS v(slot_name, database, xmin, catalog_xmin, wal_status, restart_lsn, conflicting, invalidation_reason)`);
    // Which slots hold THIS database's data horizon (17+ shape, none invalidated). '2'::xid is
    // FrozenTransactionId: pg_catalog.age() reads it as 2147483647, so a catalog_xmin mixed into the age shows.
    await client.query(`CREATE TEMP VIEW slots_scope AS
      SELECT * FROM (VALUES
        ('logical-here-catalog-only', ${here}, NULL::xid, '2'::xid, 'reserved', '0/1'::pg_lsn, false, NULL::text),
        ('physical-xmin', NULL::name, ${xmin}, NULL::xid, 'reserved', '0/1'::pg_lsn, NULL::boolean, NULL::text),
        ('other-database-xmin', 'another_database'::name, ${xmin}, '2'::xid, 'reserved', '0/1'::pg_lsn, false, NULL::text),
        ('other-database-catalog-only', 'another_database'::name, NULL::xid, '2'::xid, 'reserved', '0/1'::pg_lsn, false, NULL::text)
      ) AS v(slot_name, database, xmin, catalog_xmin, wal_status, restart_lsn, conflicting, invalidation_reason)`);
  });

  afterAll(async () => {
    await client.end();
    await db.drop();
  });

  const shaped = (view: string): Queryable => ({
    query: (text, values) =>
      client.query(text.replaceAll('pg_catalog.pg_replication_slots', `pg_temp.${view}`), values),
  });
  const slotIds = async (view: string): Promise<string[]> =>
    (await horizonAge(shaped(view))).holders
      .filter((holder) => holder.kind === 'slot')
      .map((holder) => holder.id)
      .sort();

  it("the fixtures follow the real view: its columns match the server version's shape", async () => {
    const { rows } = await client.query(
      `SELECT pg_catalog.current_setting('server_version_num')::int AS version,
              pg_catalog.array_agg(attname::text ORDER BY attname) AS columns
         FROM pg_catalog.pg_attribute
        WHERE attrelid = 'pg_catalog.pg_replication_slots'::regclass AND attnum > 0 AND NOT attisdropped`,
    );
    const { version, columns } = rows[0] as { version: number; columns: string[] };
    expect(columns).toEqual(
      expect.arrayContaining(['slot_name', 'database', 'xmin', 'catalog_xmin', 'wal_status', 'restart_lsn']),
    );
    expect(columns.includes('conflicting')).toBe(version >= 160000);
    expect(columns.includes('invalidation_reason')).toBe(version >= 170000);
  });

  it('every invalidation fixture slot has an xmin, so only the invalidation marker can drop it', async () => {
    for (const [view, count] of [
      ['slots_15', 5],
      ['slots_16', 7],
      ['slots_17', 6],
    ] as const) {
      const { rows } = await shaped(view).query(
        `SELECT pg_catalog.count(*)::int AS n FROM pg_catalog.pg_replication_slots WHERE xmin IS NOT NULL`,
      );
      expect(rows).toEqual([{ n: count }]);
    }
  });

  it('15: a slot with a null restart_lsn and wal_status lost is invalidated and does not count; the others do', async () => {
    expect(await slotIds('slots_15')).toEqual(['lost-with-restart-lsn', 'no-wal-reserved', 'valid']);
  });

  it('16: conflicting marks an invalidated logical slot whatever wal_status says; a physical one is invalidated by wal_status lost', async () => {
    // 'wal-gone-not-invalidated-logical' reads 'lost' with conflicting false: its WAL is gone but it is not
    // invalidated yet, so slot.c still applies its xmin. A wal_status test on a logical slot would drop it.
    expect(await slotIds('slots_16')).toEqual([
      'valid-logical',
      'valid-physical',
      'wal-gone-not-invalidated-logical',
    ]);
  });

  it('17+: invalidation_reason marks an invalidated slot whatever wal_status and conflicting say', async () => {
    // 'wal-gone-not-invalidated-physical' reads 'lost' with no reason: its WAL is gone but the checkpointer
    // has not invalidated it yet, so slot.c still applies its xmin. A 16-style wal_status test would drop it.
    expect(await slotIds('slots_17')).toEqual([
      'valid-logical',
      'valid-physical',
      'wal-gone-not-invalidated-physical',
    ]);
  });

  it('a counted slot keeps its age; an invalidated one is not in the report at all', async () => {
    const report = await horizonAge(shaped('slots_17'));
    const slots = report.holders.filter((holder) => holder.kind === 'slot');
    expect(slots).toHaveLength(3);
    for (const slot of slots) {
      expect(slot.age).toBeGreaterThanOrEqual(0);
      expect(slot).toMatchObject({ applicationName: null, state: null, backendType: null, hidden: false });
    }
  });

  it('a slot holds the data horizon by its xmin whatever its database; catalog_xmin alone holds nothing here', async () => {
    // procarray.c ComputeXidHorizons: slot_xmin (all slots of the cluster) backs up the data horizon of
    // every database, slot_catalog_xmin only the catalog and shared ones.
    expect(await slotIds('slots_scope')).toEqual(['other-database-xmin', 'physical-xmin']);
  });

  it("a slot's age is the age of its xmin; an older catalog_xmin does not raise it", async () => {
    // The fixture's catalog_xmin must really read older, or this test proves nothing.
    const { rows } = await client.query(`SELECT pg_catalog.age('2'::xid)::int AS age`);
    expect(rows).toEqual([{ age: 2147483647 }]);
    const report = await horizonAge(shaped('slots_scope'));
    const slots = report.holders.filter((holder) => holder.kind === 'slot');
    expect(slots.map((slot) => slot.id).sort()).toEqual(['other-database-xmin', 'physical-xmin']);
    for (const slot of slots) {
      expect(slot.age).toBeGreaterThanOrEqual(0);
      expect(slot.age).toBeLessThan(1_000_000);
    }
    expect(report.age).toBeLessThan(1_000_000);
  });
});
