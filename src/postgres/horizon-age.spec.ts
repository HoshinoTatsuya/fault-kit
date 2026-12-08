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
