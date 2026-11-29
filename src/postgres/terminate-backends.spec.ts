import { Client, Pool } from 'pg';

import { freshDatabase } from '../testing/fresh-database';
import { BackendTerminationError } from './backend-termination.error';
import { holdSnapshot } from './hold-snapshot';
import { terminateBackends } from './terminate-backends';

describe('terminateBackends on a real Postgres', () => {
  let db: Awaited<ReturnType<typeof freshDatabase>>;
  let admin: Client;

  beforeEach(async () => {
    db = await freshDatabase();
    admin = new Client({ connectionString: db.url });
    await admin.connect();
  });

  afterEach(async () => {
    await admin.end();
    await db.drop();
  });

  const named = async (name: string): Promise<{ client: Client; pid: number; errors: Error[] }> => {
    const client = new Client({ connectionString: db.url, application_name: name });
    const errors: Error[] = [];
    client.on('error', (error) => errors.push(error));
    await client.connect();
    const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    return { client, pid: rows[0]?.pid ?? -1, errors };
  };

  it('terminates exactly the matching ones; does not touch the neighbour and its own connection; the terminated are already dead', async () => {
    // The name is unique per run: neighbouring spec files go to the same server.
    const name = `victim-${db.url.split('/').pop()}`;
    const victimA = await named(name);
    const victimB = await named(name);
    const bystander = await named(`bystander-${name}`);
    try {
      const killed = await terminateBackends(admin, { applicationName: name });
      expect(killed).toEqual([victimA.pid, victimB.pid].sort((a, b) => a - b));
      const { rows } = await admin.query('SELECT pid FROM pg_stat_activity WHERE pid = ANY($1::int[])', [
        [victimA.pid, victimB.pid],
      ]);
      expect(rows).toEqual([]);
      await expect(victimA.client.query('SELECT 1')).rejects.toThrow();
      expect((await bystander.client.query('SELECT 7 AS n')).rows).toEqual([{ n: 7 }]);
      expect((await admin.query('SELECT 1 AS n')).rows).toEqual([{ n: 1 }]);
    } finally {
      for (const each of [victimA, victimB, bystander]) {
        await each.client.end().catch(() => undefined);
      }
    }
  });

  it('a filter by its own pid — its own connection is not terminated', async () => {
    const { rows } = await admin.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    expect(await terminateBackends(admin, { pid: rows[0]?.pid ?? -1 })).toEqual([]);
    expect((await admin.query('SELECT 1 AS n')).rows).toEqual([{ n: 1 }]);
  });

  it('a terminated holder: whenLost — an event, the process is alive, release resolves', async () => {
    const holder = await holdSnapshot(db.url, { applicationName: 'held-victim' });
    const lost = holder.whenLost();
    expect(await terminateBackends(admin, { pid: [holder.pid], state: 'idle in transaction' })).toEqual([
      holder.pid,
    ]);
    expect((await lost).message).toMatch(/terminat/i);
    await expect(holder.release()).resolves.toBeUndefined();
  });

  it('an empty filter is a refusal, not "terminate everyone"', async () => {
    // Bypassing the types (a call from JavaScript): the type does not let an empty filter through.
    await expect(terminateBackends(admin, {} as never)).rejects.toThrow('the connection filter is empty');
    await expect(terminateBackends(admin, { pid: 1 }, { waitMs: 0 })).rejects.toThrow(RangeError);
  });

  it('without permissions — a refusal (others are not visible / the server forbade it), not an empty list', async () => {
    const role = `fk_${db.url.split('/').pop()}`;
    await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD 'x'`);
    const victimName = `superuser-victim-${role}`;
    const victim = await named(victimName);
    const url = new URL(db.url);
    url.username = role;
    url.password = 'x';
    const weak = new Client({ connectionString: url.toString() });
    await weak.connect();
    try {
      await expect(terminateBackends(weak, { applicationName: victimName })).rejects.toMatchObject({
        code: '42501',
      });
      await expect(terminateBackends(weak, { pid: victim.pid, state: 'idle' })).rejects.toThrow(
        'the role does not see the state',
      );
      expect((await victim.client.query('SELECT 1 AS n')).rows).toEqual([{ n: 1 }]);
    } finally {
      await weak.end();
      await victim.client.end();
      await admin.query(`DROP ROLE ${role}`).catch(() => undefined);
    }
  });

  it('by default — only the current database: a holder of a neighbouring database is not terminated; database / anyDatabase — terminated', async () => {
    const other = await freshDatabase();
    try {
      const name = `neighbour-${other.url.split('/').pop()}`;
      const neighbour = await holdSnapshot(other.url, { applicationName: name });
      expect(await terminateBackends(admin, { applicationName: name })).toEqual([]);
      expect(neighbour.lostWith).toBeUndefined();
      await neighbour.release();
      const byName = await holdSnapshot(other.url, { applicationName: name });
      expect(
        await terminateBackends(admin, { applicationName: name, database: other.url.split('/').pop() ?? '' }),
      ).toEqual([byName.pid]);
      await byName.release();
      const anywhere = await holdSnapshot(other.url, { applicationName: name });
      expect(await terminateBackends(admin, { applicationName: name, anyDatabase: true })).toEqual([
        anywhere.pid,
      ]);
      await anywhere.release();
      await expect(
        terminateBackends(admin, { applicationName: name, database: 'x', anyDatabase: true } as never),
      ).rejects.toThrow('database and anyDatabase together');
    } finally {
      await other.drop();
    }
  });

  it("through a pool: one connection for the whole call — the pool's own connection is not terminated, the call does not fail with 57P01", async () => {
    const name = `pool-${db.url.split('/').pop()}`;
    const pool = new Pool({ connectionString: db.url, application_name: name, max: 2 });
    pool.on('error', () => undefined);
    try {
      const busy = await pool.connect();
      busy.on('error', () => undefined);
      const idle = await pool.connect();
      const busyPid = (await busy.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
      const idlePid = (await idle.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
      idle.release();
      const direct = jest.spyOn(pool, 'query');
      expect(await terminateBackends(pool, { applicationName: name })).toEqual([busyPid]);
      expect(direct).not.toHaveBeenCalled();
      const after = await pool.connect();
      expect((await after.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid).toBe(
        idlePid,
      );
      after.release();
      busy.release(true);
    } finally {
      await pool.end();
    }
  });

  it('a server refusal in the middle of the list — BackendTerminationError with the already terminated ones (they are dead), not a lost result', async () => {
    const role = `fkw_${db.url.split('/').pop()}`;
    await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD 'x'`);
    const url = new URL(db.url);
    url.username = role;
    url.password = 'x';
    const name = `mixed-${role}`;
    const own = new Client({ connectionString: url.toString(), application_name: name });
    own.on('error', () => undefined);
    await own.connect();
    const ownPid = (await own.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid ?? -1;
    const foreign = await named(name);
    const weak = new Client({ connectionString: url.toString() });
    await weak.connect();
    try {
      expect(ownPid).toBeLessThan(foreign.pid);
      const failure = await terminateBackends(weak, { applicationName: name }).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(BackendTerminationError);
      expect(failure).toMatchObject({ code: '42501', terminated: [ownPid], failed: [foreign.pid] });
      const { rows } = await admin.query('SELECT pid FROM pg_stat_activity WHERE pid = $1', [ownPid]);
      expect(rows).toEqual([]);
      expect((await foreign.client.query('SELECT 1 AS n')).rows).toEqual([{ n: 1 }]);
    } finally {
      await weak.end();
      await own.end().catch(() => undefined);
      await foreign.client.end();
      await admin.query(`DROP ROLE ${role}`).catch(() => undefined);
    }
  });

  it('pid in the filter: an empty list, NaN, a fraction — a refusal before the query', async () => {
    for (const pid of [[], Number.NaN, 1.5, [0]] as never[]) {
      await expect(terminateBackends(admin, { pid })).rejects.toThrow(
        'connection pids must be a non-empty list',
      );
    }
  });

  it.each([['130012'], ['140019']])(
    'a server older than 15 (%s) — a refusal with an explanation: Postgres 15–18 are supported',
    async (version) => {
      const queries: string[] = [];
      const old = {
        query: async (text: string) => {
          queries.push(text);
          return { rows: [{ v: version }] };
        },
      };
      await expect(terminateBackends(old, { applicationName: 'x' })).rejects.toThrow(
        'requires Postgres 15+ (supported: 15–18)',
      );
      expect(queries).toHaveLength(1);
    },
  );
});
