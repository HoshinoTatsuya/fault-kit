import { Client } from 'pg';

import { DROP_MODE } from '../tcp/drop-mode.constant';
import { FaultProxy } from '../tcp/fault-proxy';
import { freshDatabase } from '../testing/fresh-database';
import { settledResources } from '../testing/settled-resources';
import { holdLock } from './hold-lock';
import { holdSnapshot } from './hold-snapshot';
import { holdWriter } from './hold-writer';
import { idleInTransaction } from './idle-in-transaction';
import { LOCK_MODE } from './lock-mode.constant';
import { terminateBackends } from './terminate-backends';

describe('holders: name, isolation, ceilings, lock scope', () => {
  let db: Awaited<ReturnType<typeof freshDatabase>>;
  let admin: Client;

  beforeAll(async () => {
    db = await freshDatabase();
    admin = new Client({ connectionString: db.url });
    await admin.connect();
    await admin.query(
      'CREATE TABLE parted (id int) PARTITION BY RANGE (id); ' +
        'CREATE TABLE parted_1 PARTITION OF parted FOR VALUES FROM (0) TO (10); ' +
        'CREATE TABLE parted_2 PARTITION OF parted FOR VALUES FROM (10) TO (20)',
    );
  });

  afterAll(async () => {
    await admin.end();
    await db.drop();
  });

  const serverName = async (pid: number): Promise<string | undefined> =>
    (
      await admin.query<{ name: string }>(
        'SELECT application_name AS name FROM pg_stat_activity WHERE pid = $1',
        [pid],
      )
    ).rows[0]?.name;

  const withParam = (name: string): string => {
    const url = new URL(db.url);
    url.searchParams.set('application_name', name);
    return url.toString();
  };

  it('application_name from the connection string: the holder reports what the server sees and is terminated by it', async () => {
    const held = await holdSnapshot(withParam('from-url'));
    try {
      expect({ reported: held.applicationName, server: await serverName(held.pid) }).toEqual({
        reported: 'from-url',
        server: 'from-url',
      });
      expect(await terminateBackends(admin, { applicationName: held.applicationName })).toEqual([held.pid]);
    } finally {
      await held.release();
    }
  });

  it('an explicit name wins over the connection string — on the server too', async () => {
    await using held = await holdSnapshot(withParam('from-url'), { applicationName: 'explicit' });
    expect({ reported: held.applicationName, server: await serverName(held.pid) }).toEqual({
      reported: 'explicit',
      server: 'explicit',
    });
  });

  it('ClientConfig with application_name and a string with another name — what the server chose is reported', async () => {
    await using held = await holdSnapshot({
      connectionString: withParam('from-url'),
      application_name: 'cfg',
    });
    expect(held.applicationName).toBe(await serverName(held.pid));
  });

  it("the pid and the name are read INSIDE the holder's transaction, by the last query", async () => {
    await using held = await holdLock(db.url, 'parted', LOCK_MODE.accessShare);
    const { rows } = await admin.query<{ query: string; open: boolean }>(
      'SELECT query, xact_start IS NOT NULL AS open FROM pg_stat_activity WHERE pid = $1',
      [held.pid],
    );
    expect(rows).toEqual([
      {
        query:
          "SELECT pg_catalog.pg_backend_pid() AS pid, pg_catalog.current_setting('application_name') AS name, pg_catalog.pg_current_xact_id_if_assigned()::text AS xid",
        open: true,
      },
    ]);
  });

  it.each(['repeatable read', 'serializable'])(
    'idleInTransaction and holdLock with default_transaction_isolation=%s do not hold the horizon',
    async (isolation) => {
      const connection = {
        connectionString: db.url,
        options: `-c default_transaction_isolation=${isolation.replace(' ', '\\ ')}`,
      };
      await using idle = await idleInTransaction(connection);
      await using lock = await holdLock(connection, 'parted', LOCK_MODE.accessShare);
      const { rows } = await admin.query(
        'SELECT pid, backend_xmin IS NULL AS no_snapshot FROM pg_stat_activity WHERE pid = ANY($1::int[]) ORDER BY pid',
        [[idle.pid, lock.pid]],
      );
      expect(rows).toEqual(
        [idle.pid, lock.pid].sort((a, b) => a - b).map((pid) => ({ pid, no_snapshot: true })),
      );
    },
  );

  it('holdLock on a partitioned table locks the partitions too; only — only the table itself', async () => {
    const locked = async (only: boolean): Promise<string[]> => {
      await using held = await holdLock(db.url, 'parted', LOCK_MODE.share, { only });
      const { rows } = await admin.query<{ rel: string }>(
        "SELECT relation::regclass::text AS rel FROM pg_locks WHERE pid = $1 AND locktype = 'relation' AND relation::regclass::text LIKE 'parted%' ORDER BY 1",
        [held.pid],
      );
      return rows.map((row) => row.rel);
    };
    expect(await locked(false)).toEqual(['parted', 'parted_1', 'parted_2']);
    expect(await locked(true)).toEqual(['parted']);
    await using writer = await holdWriter(db.url, 'parted', { only: true });
    const { rows } = await admin.query(
      "SELECT relation::regclass::text AS rel FROM pg_locks WHERE pid = $1 AND locktype = 'relation' AND relation::regclass::text LIKE 'parted%'",
      [writer.pid],
    );
    expect(rows).toEqual([{ rel: 'parted' }]);
  });

  it('lock options on holders without a lock — a refusal, not silent ignoring', async () => {
    await expect(holdSnapshot(db.url, { lockTimeoutMs: 100 } as never)).rejects.toThrow(
      'lockTimeoutMs has no effect on holdSnapshot',
    );
    await expect(idleInTransaction(db.url, { only: true } as never)).rejects.toThrow(
      'only has no effect on idleInTransaction',
    );
  });

  it('ceilings: timeoutMs is a positive integer; lockTimeoutMs must be less than timeoutMs', async () => {
    await expect(holdSnapshot(db.url, { timeoutMs: 0 })).rejects.toThrow(
      'timeoutMs must be an integer from 1 to',
    );
    await expect(
      holdLock(db.url, 'parted', LOCK_MODE.share, { lockTimeoutMs: 500, timeoutMs: 500 }),
    ).rejects.toThrow('lockTimeoutMs (500) is not less than timeoutMs (500)');
    await using unlimitedLock = await holdLock(db.url, 'parted', LOCK_MODE.share, {
      lockTimeoutMs: 0,
      timeoutMs: 500,
    });
    expect(unlimitedLock.pid).toBeGreaterThan(0);
  });

  it('timeoutMs above the Node timer ceiling (2³¹−1) — a refusal before connecting, not "did not open" after 1 ms', async () => {
    for (const open of [
      () => holdSnapshot(db.url, { timeoutMs: 2 ** 31 }),
      () => idleInTransaction(db.url, { timeoutMs: 2 ** 31 }),
      () => holdLock(db.url, 'parted', LOCK_MODE.share, { timeoutMs: 2 ** 31 }),
      () => holdWriter(db.url, 'parted', { timeoutMs: 2 ** 31 }),
    ]) {
      await expect(open()).rejects.toThrow('timeoutMs must be an integer from 1 to 2147483647 ms');
    }
    await using longest = await holdSnapshot(db.url, { timeoutMs: 2 ** 31 - 1 });
    expect(longest.pid).toBeGreaterThan(0);
  });

  it('timeoutMs less than 5000 without lockTimeoutMs: the lock default is derived from it, not a RangeError', async () => {
    await admin.query(
      'CREATE TABLE IF NOT EXISTS cfg_a (id int); CREATE TABLE IF NOT EXISTS cfg_b (id int); CREATE TABLE IF NOT EXISTS cfg_c (id int)',
    );
    await using lock = await holdLock(db.url, 'cfg_a', LOCK_MODE.share, { timeoutMs: 3000 });
    await using writer = await holdWriter(db.url, 'cfg_b', { timeoutMs: 5000 });
    expect([lock.pid, writer.pid].every((pid) => pid > 0)).toBe(true);
    // The default is half the ceiling: the holder waits 1500 ms for a foreign lock and refuses by lock_timeout (55P03),
    // not by its own ceiling of 3000 ms.
    await using exclusive = await holdLock(db.url, 'cfg_c', LOCK_MODE.accessExclusive);
    const baseline = await settledResources();
    await expect(holdLock(db.url, 'cfg_c', LOCK_MODE.share, { timeoutMs: 3000 })).rejects.toMatchObject({
      code: '55P03',
    });
    // A server refusal on opening: the holder's connection is closed, its ceiling is cleared — the resources are as before the call.
    expect(await settledResources()).toEqual(baseline);
    expect(exclusive.pid).toBeGreaterThan(0);
  });

  it('opening through a swallowing proxy: a refusal by timeoutMs, without hanging resources', async () => {
    const target = new URL(db.url);
    const baseline = await settledResources();
    const proxy = await FaultProxy.start({ host: target.hostname, port: Number(target.port || 5432) });
    proxy.blackholeNew();
    const url = new URL(db.url);
    url.hostname = proxy.host;
    url.port = String(proxy.port);
    await expect(holdSnapshot(url.toString(), { timeoutMs: 300 })).rejects.toThrow(
      'the holder did not open within 300 ms',
    );
    await proxy.close();
    expect(await settledResources()).toEqual(baseline);
  });

  /**
   * The opening ceiling is one for the whole refusal: after it closing the broken
   * connection must not wait for another ceiling of the same length (`client.end()`
   * on a destroyed socket would not get 'end'). The deadline is checked by a race with
   * a timer of one and a half ceilings, not by clocks.
   */
  it('opening through a swallowing proxy: a refusal before one and a half ceilings, not after two', async () => {
    const target = new URL(db.url);
    const proxy = await FaultProxy.start({ host: target.hostname, port: Number(target.port || 5432) });
    proxy.blackholeNew();
    const url = new URL(db.url);
    url.hostname = proxy.host;
    url.port = String(proxy.port);
    let timer: NodeJS.Timeout | undefined;
    try {
      const outcome = await Promise.race([
        holdSnapshot(url.toString(), { timeoutMs: 600 }).then(
          () => 'opened',
          (error: Error) => error.message,
        ),
        new Promise<string>((resolve) => {
          timer = setTimeout(() => resolve('longer than one and a half ceilings'), 900);
        }),
      ]);
      expect(outcome).toBe('the holder did not open within 600 ms');
    } finally {
      clearTimeout(timer);
      await proxy.close();
    }
  });

  it('release through a frozen proxy: a refusal by timeoutMs (the rollback is not confirmed), the connection is broken', async () => {
    const target = new URL(db.url);
    const proxy = await FaultProxy.start({ host: target.hostname, port: Number(target.port || 5432) });
    try {
      const url = new URL(db.url);
      url.hostname = proxy.host;
      url.port = String(proxy.port);
      const held = await holdSnapshot(url.toString(), { timeoutMs: 300 });
      proxy.freeze();
      await expect(held.release()).rejects.toThrow(
        `the rollback of holder ${held.pid} was not confirmed within 300 ms`,
      );
      // A break by our own ceiling is a pg error during release(), but not a break by the server.
      await expect(held.whenLost()).rejects.toThrow('was released: there was no break');
      expect(held.lostWith).toBeUndefined();
      proxy.thaw();
    } finally {
      await proxy.close();
    }
  });

  const viaProxy = async (): Promise<{ proxy: FaultProxy; url: string }> => {
    const target = new URL(db.url);
    const proxy = await FaultProxy.start({ host: target.hostname, port: Number(target.port || 5432) });
    const url = new URL(db.url);
    url.hostname = proxy.host;
    url.port = String(proxy.port);
    return { proxy, url: url.toString() };
  };

  it('whenLost: closing the connection without a server error (a balancer FIN) is a break too', async () => {
    const { proxy, url } = await viaProxy();
    try {
      const held = await holdSnapshot(url);
      const lost = held.whenLost();
      proxy.drop(DROP_MODE.close);
      expect((await lost).message).toBe('Connection terminated unexpectedly');
      expect(held.lostWith).toBe(await lost);
      await held.release();
    } finally {
      await proxy.close();
    }
  });

  it('whenLost after release without a break — a refusal, not an eternal wait; errors of our own close are not a break', async () => {
    const held = await holdSnapshot(db.url);
    const lost = held.whenLost();
    await held.release();
    await expect(lost).rejects.toThrow(`holder ${held.pid} was released: there was no break`);
    expect(held.lostWith).toBeUndefined();
  });

  it('holdWriter returns the assigned transaction id; a holder without a write — undefined', async () => {
    await using writer = await holdWriter(db.url, 'parted', { only: true });
    await using snapshot = await holdSnapshot(db.url);
    const { rows } = await admin.query<{ xid: string }>(
      'SELECT backend_xid::text AS xid FROM pg_stat_activity WHERE pid = $1',
      [writer.pid],
    );
    expect({ writer: writer.xid, snapshot: snapshot.xid }).toEqual({
      writer: rows[0]?.xid,
      snapshot: undefined,
    });
    expect(writer.xid).toMatch(/^\d+$/);
  });

  it('a table name longer than 63 bytes and a non-boolean only are refused before connecting; null options are refused', async () => {
    // Two-byte letters (Latin small e with acute, U+00E9): 32 of them are 64 bytes.
    await expect(holdLock(db.url, 'é'.repeat(32), LOCK_MODE.share)).rejects.toThrow(
      'longer than 63 bytes (64)',
    );
    await expect(holdLock(db.url, 'parted', LOCK_MODE.share, { only: 'yes' as never })).rejects.toThrow(
      'only must be true or false',
    );
    await expect(holdSnapshot(db.url, null as never)).rejects.toThrow(
      'the holdSnapshot options must be an object',
    );
    await using unset = await holdSnapshot(db.url, { lockTimeoutMs: undefined } as never);
    expect(unset.pid).toBeGreaterThan(0);
  });

  it('freshDatabase: await using drops the database', async () => {
    let name = '';
    {
      await using scratch = await freshDatabase();
      name = new URL(scratch.url).pathname.slice(1);
      expect((await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rows).toHaveLength(
        1,
      );
    }
    expect((await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rows).toEqual([]);
  });
});
