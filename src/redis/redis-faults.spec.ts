import { Redis } from 'ioredis';

import { expectPendingThrough } from '../assert/expect-pending-through';
import { closeRedis } from '../testing/close-redis';
import { startEchoServer } from '../testing/echo-server';
import { redisTarget } from '../testing/redis-target';
import { resourcesLeft } from '../testing/resources-left';
import { roundTrips } from '../testing/round-trips';
import { settledResources } from '../testing/settled-resources';
import { RedisFaults } from './redis-faults';
import { RedisPause } from './redis-pause';
import { REDIS_PAUSE_MODE } from './redis-pause-mode.constant';

describe('RedisFaults on a real Redis', () => {
  const clients: Redis[] = [];
  const open = (name?: string): Redis => {
    const { host, port } = redisTarget();
    const client = new Redis(port, host, name === undefined ? {} : { connectionName: name });
    client.on('error', () => undefined);
    clients.push(client);
    return client;
  };

  let baseline: Record<string, number>;

  beforeEach(async () => {
    baseline = await settledResources();
  });

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => closeRedis(client)));
    // The test releases everything it opened: the `disconnect()` timer of a broken client held the jest worker after the file.
    expect(resourcesLeft(baseline, await settledResources())).toEqual({});
  });

  it('pause(write): a write waits while a read of another client goes through 20 times; unpause — the write goes through', async () => {
    const admin = open();
    const writer = open();
    const reader = open();
    await Promise.all([admin.ping(), writer.ping(), reader.ping()]);
    const pause = await new RedisFaults(admin).pause(60_000, REDIS_PAUSE_MODE.write);
    const write = writer.set('fault-kit:paused', 'written');
    await expectPendingThrough(
      write,
      roundTrips(20, () => reader.get('fault-kit:paused')),
      'SET under a pause',
    );
    await pause.unpause();
    expect(await write).toBe('OK');
    expect(await reader.get('fault-kit:paused')).toBe('written');
  });

  it('pause(all): reads wait too while the echo witness answered 50 times; the pause expires — the command runs', async () => {
    const admin = open();
    const client = open();
    await client.set('fault-kit:all', 'value');
    const echo = await startEchoServer();
    try {
      const pause = await new RedisFaults(admin).pause(1500, REDIS_PAUSE_MODE.all);
      expect(pause.mode).toBe('ALL');
      const read = client.get('fault-kit:all');
      await expectPendingThrough(read, roundTrips(50, echo.roundTrip), 'GET under an ALL pause');
      await pause.unpause();
      expect(await read).toBe('value');
    } finally {
      await echo.close();
    }
  });

  it('pause: a non-positive duration and an unknown mode are refused without a command', async () => {
    const faults = new RedisFaults(open());
    await expect(faults.pause(0, REDIS_PAUSE_MODE.write)).rejects.toThrow(RangeError);
    await expect(faults.pause(100, undefined as never)).rejects.toThrow('unknown pause mode: undefined');
    await expect(faults.pause(100, 'READ' as never)).rejects.toThrow('unknown pause mode');
  });

  it('killClients: breaks exactly the matching ones; not the neighbour and not the administrative connection', async () => {
    const name = `victim-${process.pid}-${Date.now().toString(36)}`;
    const admin = open(name);
    const victim = open(name);
    const bystander = open('bystander');
    const victimId = Number(await victim.call('CLIENT', 'ID'));
    const bystanderId = Number(await bystander.call('CLIENT', 'ID'));
    const adminId = Number(await admin.call('CLIENT', 'ID'));
    const closed = new Promise((resolve) => victim.once('close', resolve));
    expect(await new RedisFaults(admin).killClients({ name })).toEqual([victimId]);
    await closed;
    expect(Number(await victim.call('CLIENT', 'ID'))).not.toBe(victimId);
    expect(Number(await bystander.call('CLIENT', 'ID'))).toBe(bystanderId);
    expect(Number(await admin.call('CLIENT', 'ID'))).toBe(adminId);
  });

  it('killClients by id and address; a condition that did not match — nobody', async () => {
    const admin = open();
    const victim = open();
    const id = Number(await victim.call('CLIENT', 'ID'));
    const faults = new RedisFaults(admin);
    const adminId = Number(await admin.call('CLIENT', 'ID'));
    expect(await faults.killClients({ id: adminId })).toEqual([]);
    expect(Number(await admin.call('CLIENT', 'ID'))).toBe(adminId);
    expect(await faults.killClients({ id, name: 'other-name' })).toEqual([]);
    expect(await faults.killClients({ id: [id] })).toEqual([id]);
  });

  it('killClients: an empty filter is a refusal, not "break everyone"', async () => {
    // Bypassing the types (a call from JavaScript): the type does not let an empty filter through.
    await expect(new RedisFaults(open()).killClients({} as never)).rejects.toThrow(
      'the client filter is empty',
    );
  });

  it.each([
    ['EVAL of a script without the no-writes flag', (client: Redis) => client.call('EVAL', 'return 1', '0')],
    ['PUBLISH', (client: Redis) => client.publish('fault-kit:channel', 'x')],
    ['PFCOUNT', (client: Redis) => client.pfcount('fault-kit:hll')],
  ])(
    'pause(write) also stops %s while a read of another client goes through 20 times',
    async (_name, command) => {
      const admin = open();
      const client = open();
      const reader = open();
      await Promise.all([admin.ping(), client.ping(), reader.ping()]);
      const pause = await new RedisFaults(admin).pause(60_000, REDIS_PAUSE_MODE.write);
      const stalled = command(client);
      await expectPendingThrough(
        stalled,
        roundTrips(20, () => reader.get('fault-kit:paused')),
        'a command under a WRITE pause',
      );
      await pause.unpause();
      await stalled;
    },
  );

  it('pause(write): an expired key is invisible to reads but is not deleted until the pause is lifted', async () => {
    const admin = open();
    const { host, port } = redisTarget();
    const own = new Redis(port, host, { db: 15 });
    own.on('error', () => undefined);
    clients.push(own);
    await own.flushdb();
    const key = `fault-kit:expiring:${process.pid}`;
    await own.set(key, 'v', 'PX', 20);
    const pause = await new RedisFaults(admin).pause(60_000, REDIS_PAUSE_MODE.write);
    try {
      // A pause, not a measurement: the key TTL (20 ms) has certainly expired within 200 ms.
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect({ value: await own.get(key), size: await own.dbsize() }).toEqual({ value: null, size: 1 });
    } finally {
      await pause.unpause();
    }
    expect(await own.get(key)).toBe(null);
    expect(await own.dbsize()).toBe(0);
  });

  it('await using with a WRITE pause lifts it right away on leaving the block', async () => {
    const admin = open();
    const writer = open();
    await Promise.all([admin.ping(), writer.ping()]);
    {
      await using pause = await new RedisFaults(admin).pause(60_000, REDIS_PAUSE_MODE.write);
      expect(pause.ms).toBe(60_000);
    }
    expect(await writer.set('fault-kit:after-using', '1')).toBe('OK');
  });

  it('killClients by addr — exactly the client with this address', async () => {
    const admin = open();
    const victim = open();
    const bystander = open();
    const id = Number(await victim.call('CLIENT', 'ID'));
    const bystanderId = Number(await bystander.call('CLIENT', 'ID'));
    const info = String(await victim.call('CLIENT', 'INFO'));
    const addr = /addr=(\S+)/.exec(info)?.[1] ?? '';
    expect(await new RedisFaults(admin).killClients({ addr })).toEqual([id]);
    expect(Number(await bystander.call('CLIENT', 'ID'))).toBe(bystanderId);
  });

  it('parsing CLIENT LIST by spaces is correct: the server does not accept spaces in a name and lib-name', async () => {
    const client = open();
    await expect(client.call('CLIENT', 'SETNAME', 'a b')).rejects.toThrow(/spaces/i);
    await expect(client.call('CLIENT', 'SETINFO', 'LIB-NAME', 'a b')).rejects.toThrow(/spaces|newlines/i);
  });

  it('killClients by ip — all connections from the address, the port does not matter', async () => {
    const admin = open();
    const first = open('by-ip');
    const second = open('by-ip');
    const ids = [Number(await first.call('CLIENT', 'ID')), Number(await second.call('CLIENT', 'ID'))];
    const info = String(await first.call('CLIENT', 'INFO'));
    const ip = (/addr=(\S+):\d+/.exec(info)?.[1] ?? '') as string;
    // The administrative connection from the same address is not broken (SKIPME); the others from the address are.
    const killed = await new RedisFaults(admin).killClients({ ip, name: 'by-ip' });
    expect(killed).toEqual([...ids].sort((a, b) => a - b));
  });

  it('killClients by libName — by the lib-name field of CLIENT LIST', async () => {
    const admin = open();
    const victim = open();
    const id = Number(await victim.call('CLIENT', 'ID'));
    await victim.call('CLIENT', 'SETINFO', 'LIB-NAME', `fk-lib-${process.pid}`);
    expect(await new RedisFaults(admin).killClients({ libName: `fk-lib-${process.pid}` })).toEqual([id]);
  });
});

describe('RedisFaults on a fake administrative connection', () => {
  it('libName on a server without lib-name (Redis < 7.2) — a refusal, not "nobody found"', async () => {
    const calls: string[][] = [];
    const admin = {
      call: async (...args: Array<string | number>): Promise<unknown> => {
        calls.push(args.map(String));
        return 'id=5 addr=127.0.0.1:5000 name=worker\nid=6 addr=127.0.0.1:5001 name=\n';
      },
    };
    await expect(new RedisFaults(admin).killClients({ libName: 'ioredis' })).rejects.toThrow(
      "the server does not report the clients' lib-name",
    );
    expect(await new RedisFaults(admin).killClients({ name: 'nobody' })).toEqual([]);
    expect(calls.every((call) => call[1] === 'LIST')).toBe(true);
  });

  it('id in the filter: an empty list, NaN, a fraction, zero — a refusal without commands', async () => {
    const calls: unknown[] = [];
    const admin = { call: async (...args: Array<string | number>): Promise<unknown> => calls.push(args) };
    for (const id of [[], Number.NaN, 1.5, 0, [3, -1]] as never[]) {
      await expect(new RedisFaults(admin).killClients({ id })).rejects.toThrow(
        'client ids must be a non-empty list',
      );
    }
    expect(calls).toEqual([]);
  });

  it('a CLIENT LIST line without a numeric id — a refusal, not CLIENT KILL ID NaN', async () => {
    const admin = { call: async (): Promise<unknown> => 'id=x name=w\n' };
    await expect(new RedisFaults(admin).killClients({ name: 'w' })).rejects.toThrow('without a numeric id');
  });

  it('ip without a port: IPv4 and IPv6 in the server format (brackets: addr=[::1]:59086 — that is how Redis 7.4 and 8 print it)', async () => {
    const admin = {
      call: async (...args: Array<string | number>): Promise<unknown> => {
        if (args[1] === 'LIST') {
          return [
            'id=1 addr=10.0.0.1:5000',
            'id=2 addr=10.0.0.11:5001',
            'id=3 addr=[::1]:59086',
            'id=4 addr=10.0.0.1:7000',
            'id=5 addr=[2001:db8::7]:6000',
            'id=6 addr=[::11]:6001',
            '',
          ].join('\n');
        }
        return 1;
      },
    };
    const faults = new RedisFaults(admin);
    expect(await faults.killClients({ ip: '10.0.0.1' })).toEqual([1, 4]);
    expect(await faults.killClients({ ip: '::1' })).toEqual([3]);
    expect(await faults.killClients({ ip: '[::1]' })).toEqual([3]);
    expect(await faults.killClients({ ip: '2001:db8::7' })).toEqual([5]);
    expect(await faults.killClients({ addr: '[::1]:59086' })).toEqual([3]);
  });

  it.each([
    ['name', { name: '' }],
    ['addr', { addr: '' }],
    ['ip', { ip: '' }],
    ['libName', { libName: '' }],
  ])(
    'an empty string in %s — a refusal without commands: name "" would break all unnamed ones',
    async (field, filter) => {
      const calls: unknown[] = [];
      const admin = {
        call: async (...args: Array<string | number>): Promise<unknown> => {
          calls.push(args);
          return 'id=3 addr=127.0.0.1:5000 name= lib-name=\nid=4 addr=127.0.0.1:5001 name= lib-name=\n';
        },
      };
      await expect(new RedisFaults(admin).killClients(filter)).rejects.toThrow(
        `${field} must be a non-empty string`,
      );
      expect(calls).toEqual([]);
    },
  );

  it('RedisPause: the constructor checks the mode and the duration', () => {
    const admin = { call: async (): Promise<unknown> => 'OK' };
    expect(() => new RedisPause(admin, 'READ' as never, 100)).toThrow('unknown pause mode');
    expect(() => new RedisPause(admin, REDIS_PAUSE_MODE.write, 0)).toThrow(RangeError);
  });

  it('ids of the broken ones in ascending order; one not broken by the server (0) is not in the list', async () => {
    const admin = {
      call: async (...args: Array<string | number>): Promise<unknown> => {
        if (args[1] === 'LIST') {
          return 'id=9 name=w\nid=3 name=w\nid=7 name=w\n';
        }
        return args[3] === 7 ? 0 : 1;
      },
    };
    expect(await new RedisFaults(admin).killClients({ name: 'w' })).toEqual([3, 9]);
  });
});
