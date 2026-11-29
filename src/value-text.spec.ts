import { expectSettlesBefore } from './assert/expect-settles-before';
import { dockerDnsArgs } from './dns/docker-dns-args';
import { FakeDnsServer } from './dns/fake-dns-server';
import { BackendTerminationError } from './postgres/backend-termination.error';
import { holdLock } from './postgres/hold-lock';
import { holdSnapshot } from './postgres/hold-snapshot';
import { LOCK_MODE } from './postgres/lock-mode.constant';
import type { Queryable } from './postgres/queryable.type';
import { terminateBackends } from './postgres/terminate-backends';
import { RedisFaults } from './redis/redis-faults';
import { REDIS_PAUSE_MODE } from './redis/redis-pause-mode.constant';
import { FaultProxy } from './tcp/fault-proxy';
import { valueText } from './value-text';

const STRANGE = [
  ['without a prototype', (): unknown => Object.create(null)],
  [
    'with a throwing toString',
    (): unknown => ({
      toString: () => {
        throw new Error('toString');
      },
    }),
  ],
  [
    'with a throwing Symbol.toPrimitive',
    (): unknown => ({
      [Symbol.toPrimitive]: () => {
        throw new Error('toPrimitive');
      },
    }),
  ],
] as const;

/** An address the holder does not connect to: the options refusal must come earlier. */
const NOWHERE = 'postgres://fault-kit@127.0.0.1:1/none';

describe('valueText: the text of a thrown value does not throw', () => {
  it('a value without a prototype — the object tag', () => {
    expect(valueText(Object.create(null))).toBe('[object Object]');
  });

  it('a throwing toString — message, if it is a string', () => {
    const value = {
      message: 'the original cause',
      toString: () => {
        throw new Error('toString');
      },
    };
    expect(valueText(value)).toBe('the original cause');
  });

  it('a throwing Symbol.toPrimitive — the object tag', () => {
    const value = {
      [Symbol.toPrimitive]: () => {
        throw new Error('toPrimitive');
      },
    };
    expect(valueText(value)).toBe('[object Object]');
  });

  it('a throwing message getter together with a throwing toString — the fallback text', () => {
    const value = Object.create(null, {
      message: {
        get: () => {
          throw new Error('message');
        },
      },
    });
    expect(valueText(value)).toBe('[value without text]');
  });

  it('an ordinary error — "Name: message"', () => {
    expect(valueText(new TypeError('bad argument'))).toBe('TypeError: bad argument');
  });

  it('a string, a symbol and undefined — as String()', () => {
    expect(valueText('text')).toBe('text');
    expect(valueText(Symbol('label'))).toBe('Symbol(label)');
    expect(valueText(undefined)).toBe('undefined');
  });
});

/**
 * A "strange" value — in options from JavaScript bypassing the types or thrown by
 * the caller's connection — reaches the branch that builds the refusal text.
 * The answer must stay the same refusal with a text, not a TypeError instead of it.
 */
describe('a "strange" value in a refusal branch — a clear refusal, not a TypeError', () => {
  describe('tcp', () => {
    let proxy: FaultProxy | undefined;

    afterEach(async () => {
      await proxy?.close();
      proxy = undefined;
    });

    it.each(STRANGE)('FaultProxy.start: port — value %s', async (_label, make) => {
      await expect(FaultProxy.start({ host: '127.0.0.1', port: make() as number })).rejects.toThrow(
        'port must be an integer 1..65535, got [object Object]',
      );
    });

    it.each(STRANGE)('latency, drop, blackholeNew — value %s', async (_label, make) => {
      proxy = await FaultProxy.start({ host: '127.0.0.1', port: 9 });
      const started = proxy;
      expect(() => started.latency(make() as number)).toThrow('ms from 0 to 2147483647');
      expect(() => started.latency(make() as number)).toThrow('got [object Object]');
      expect(() => started.drop(make() as never)).toThrow('unknown break mode: [object Object]');
      expect(() => started.blackholeNew(make() as boolean)).toThrow(
        'blackholeNew must be true or false, got [object Object]',
      );
    });
  });

  describe('dns', () => {
    let server: FakeDnsServer | undefined;

    afterEach(async () => {
      await server?.close();
      server = undefined;
    });

    it.each(STRANGE)('FakeDnsServer.start: host and ttlSeconds — value %s', async (_label, make) => {
      await expect(FakeDnsServer.start({ host: make() as string })).rejects.toThrow(
        'the DNS server listens on an IP address, got [object Object]',
      );
      await expect(FakeDnsServer.start({ ttlSeconds: make() as number })).rejects.toThrow(
        'TTL must be an integer from 0 to 2147483647 seconds (TTL is a non-negative integer), got [object Object]',
      );
    });

    it.each(STRANGE)('delay and waitForQueries — value %s', async (_label, make) => {
      server = await FakeDnsServer.start();
      const started = server;
      expect(() => started.delay(make() as number)).toThrow('got [object Object]');
      await expect(started.waitForQueries(make() as number)).rejects.toThrow(
        'the number of queries must be an integer no less than 1, got [object Object]',
      );
    });

    it.each(STRANGE)('dockerDnsArgs: nameserver, attempts, search — value %s', (_label, make) => {
      expect(() => dockerDnsArgs({ nameserver: make() as string })).toThrow(
        'the DNS server address must be an IP, got [object Object]',
      );
      expect(() => dockerDnsArgs({ attempts: make() as number })).toThrow(
        'attempts must be an integer no less than 1, got [object Object]',
      );
      expect(() => dockerDnsArgs({ search: [make() as string] })).toThrow(
        'a search domain must be a DNS name, got [object Object]',
      );
    });
  });

  describe('postgres', () => {
    it.each(STRANGE)('holdLock: mode — value %s', async (_label, make) => {
      await expect(holdLock(NOWHERE, 'jobs', make() as never)).rejects.toThrow(
        'unknown lock mode: [object Object]',
      );
    });

    it.each(STRANGE)('holdLock: only, timeoutMs, lockTimeoutMs — value %s', async (_label, make) => {
      await expect(
        holdLock(NOWHERE, 'jobs', LOCK_MODE.accessShare, { only: make() as boolean }),
      ).rejects.toThrow('only must be true or false, got [object Object]');
      await expect(
        holdLock(NOWHERE, 'jobs', LOCK_MODE.accessShare, { timeoutMs: make() as number }),
      ).rejects.toThrow('(the Node timer ceiling), got [object Object]');
      await expect(
        holdLock(NOWHERE, 'jobs', LOCK_MODE.accessShare, { lockTimeoutMs: make() as number }),
      ).rejects.toThrow('lockTimeoutMs must be a non-negative integer number of ms, got [object Object]');
    });

    it('holdSnapshot: options — a function with a throwing toString', async () => {
      const options = Object.assign(() => undefined, {
        toString: () => {
          throw new Error('toString');
        },
      });
      await expect(holdSnapshot(NOWHERE, options as never)).rejects.toThrow(
        'the holdSnapshot options must be an object, got',
      );
    });

    /** The caller's connection: one candidate connection, the termination answers with the `failure` refusal. */
    const scripted = (failure: () => unknown): Queryable =>
      ({
        query: (text: string) => {
          if (text.includes('server_version_num')) {
            return Promise.resolve({ rows: [{ v: '170000' }] });
          }
          if (text.includes('pg_terminate_backend')) {
            return Promise.reject(failure());
          }
          return Promise.resolve({ rows: [{ pid: 4242, hidden: false }] });
        },
      }) as unknown as Queryable;

    it.each(STRANGE)('terminateBackends: waitMs — value %s', async (_label, make) => {
      await expect(
        terminateBackends(
          scripted(() => new Error('must not be called')),
          { applicationName: 'x' },
          {
            waitMs: make() as number,
          },
        ),
      ).rejects.toThrow('waitMs must be a positive integer number of ms, got [object Object]');
    });

    it.each([...STRANGE, ['null', (): unknown => null] as const])(
      'terminateBackends: the connection refused with value %s — BackendTerminationError with a text',
      async (_label, make) => {
        const failure = await terminateBackends(scripted(make), { applicationName: 'x' }).catch(
          (error: unknown) => error,
        );
        expect(failure).toBeInstanceOf(BackendTerminationError);
        const termination = failure as BackendTerminationError;
        expect({
          message: termination.message,
          code: termination.code,
          terminated: termination.terminated,
          failed: termination.failed,
        }).toEqual({
          message: `the server refused to terminate connection 4242 (no code): ${make() === null ? 'null' : '[object Object]'}; already terminated: []`,
          code: undefined,
          terminated: [],
          failed: [4242],
        });
      },
    );
  });

  describe('redis and assertions', () => {
    const admin = { call: () => Promise.reject(new Error('must not be called')) };

    it.each(STRANGE)('RedisFaults.pause: ms and mode — value %s', async (_label, make) => {
      const faults = new RedisFaults(admin);
      await expect(faults.pause(make() as number, REDIS_PAUSE_MODE.all)).rejects.toThrow(
        'the pause duration must be a positive integer number of ms, got [object Object]',
      );
      await expect(faults.pause(1000, make() as never)).rejects.toThrow(
        'unknown pause mode: [object Object]',
      );
    });

    it.each(STRANGE)('expectSettlesBefore: turns — value %s', async (_label, make) => {
      await expect(expectSettlesBefore(Promise.resolve(1), { turns: make() as number })).rejects.toThrow(
        'the number of turns must be a non-negative integer, got [object Object]',
      );
    });
  });
});
