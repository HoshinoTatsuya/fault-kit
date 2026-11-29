import { createSocket } from 'node:dgram';
import { Resolver } from 'node:dns/promises';
import { runInThisContext } from 'node:vm';

import { FakeDnsServer } from '../dns/fake-dns-server';
import { activeResources } from './active-resources';
import { resourcesLeft } from './resources-left';
import { settledResources } from './settled-resources';

/**
 * A timer set up by the jest runner code (a stack frame in node_modules/@jest or
 * jest-*) is not a spec resource: the check "released everything" does not count it. The runner
 * code is substituted here — a function with the file name of the jest reporter; a spec
 * timer with the same body counts.
 */
const startTimerFrom = (filename: string): (() => NodeJS.Timeout) =>
  runInThisContext('(function start() { return setTimeout(function tick() {}, 60000); })', { filename });

describe('activeResources: test runner timers are not counted', () => {
  it('a timer from jest code is not visible, a spec timer is visible; one removed from accounting (unref) is visible nowhere', () => {
    const before = activeResources().Timeout ?? 0;
    const runner = startTimerFrom(
      '/repo/node_modules/.pnpm/@jest+reporters@30.2.0/node_modules/@jest/reporters/build/index.js',
    )();
    const circus = startTimerFrom('/repo/node_modules/jest-circus/build/index.js')();
    const own = startTimerFrom('/repo/src/postgres/held-transaction.js')();
    try {
      expect((activeResources().Timeout ?? 0) - before).toBe(1);
      runner.unref();
      expect((activeResources().Timeout ?? 0) - before).toBe(1);
      clearTimeout(own);
      expect((activeResources().Timeout ?? 0) - before).toBe(0);
    } finally {
      clearTimeout(runner);
      clearTimeout(circus);
      clearTimeout(own);
    }
  });
});

describe('activeResources: a cleared runner timer is not subtracted from the spec timers', () => {
  it('clearTimeout of a runner timer: until the destroy event the hook still sees it, but it must not be subtracted', () => {
    const before = activeResources().Timeout ?? 0;
    const circus = startTimerFrom('/repo/node_modules/jest-circus/build/index.js')();
    const own = startTimerFrom('/repo/src/postgres/held-transaction.js')();
    try {
      expect((activeResources().Timeout ?? 0) - before).toBe(1);
      clearTimeout(circus);
      expect((activeResources().Timeout ?? 0) - before).toBe(1);
      clearTimeout(own);
      expect((activeResources().Timeout ?? 0) - before).toBe(0);
    } finally {
      clearTimeout(circus);
      clearTimeout(own);
    }
  });
});

describe('activeResources: a timer set up before the module was loaded is not counted', () => {
  // A jest worker between files and the previous file of the same worker set up timers before the spec
  // loaded the module; such a timer firing in the middle of a check turned it red on correct code.
  it('a foreign early timer went away — the count is the same; a timer set up after loading is visible', () => {
    const early = setTimeout(() => undefined, 60000);
    try {
      let fresh: typeof import('./active-resources') | undefined;
      jest.isolateModules(() => {
        fresh = require('./active-resources') as typeof import('./active-resources');
      });
      const count = (): number => fresh?.activeResources().Timeout ?? 0;
      const base = count();
      clearTimeout(early);
      expect(count()).toBe(base);
      const own = setTimeout(() => undefined, 60000);
      try {
        expect(count() - base).toBe(1);
      } finally {
        clearTimeout(own);
      }
      expect(count()).toBe(base);
    } finally {
      clearTimeout(early);
    }
  });
});

describe('activeResources: unfinished dns.Resolver queries are visible', () => {
  it('a query to a silent server is a QUERYWRAP until it is cancelled; answered and cancelled ones are not visible', async () => {
    const silent = createSocket('udp4');
    await new Promise<void>((resolve) => silent.bind(0, '127.0.0.1', resolve));
    const server = await FakeDnsServer.start({ records: { 'a.test': ['10.0.0.1'] } });
    const resolver = new Resolver({ timeout: 120_000, tries: 1 });
    try {
      const baseline = await settledResources();
      resolver.setServers([server.address]);
      expect(await resolver.resolve4('a.test')).toEqual(['10.0.0.1']);
      expect(await settledResources()).toEqual(baseline);
      resolver.setServers([`127.0.0.1:${silent.address().port}`]);
      const received = new Promise((resolve) => silent.once('message', resolve));
      const pending = resolver.resolve4('a.test');
      pending.catch(() => undefined);
      await received;
      expect(await settledResources()).toEqual({ ...baseline, QUERYWRAP: 1 });
      resolver.cancel();
      await expect(pending).rejects.toMatchObject({ code: 'ECANCELLED' });
      expect(await settledResources()).toEqual(baseline);
    } finally {
      resolver.cancel();
      await server.close();
      await new Promise<void>((resolve) => silent.close(() => resolve()));
    }
  });
});

describe('resourcesLeft: what stayed beyond the base', () => {
  it('what grew — by how much it grew, what is new — entirely; what decreased and what is unchanged do not count', () => {
    expect(
      resourcesLeft(
        { Timeout: 1, PipeWrap: 8, ProcessWrap: 2, TCPSocketWrap: 1 },
        { Timeout: 3, TCPSocketWrap: 1, QUERYWRAP: 1 },
      ),
    ).toEqual({ Timeout: 2, QUERYWRAP: 1 });
    expect(resourcesLeft({ Timeout: 1 }, { Timeout: 1 })).toEqual({});
  });
});
