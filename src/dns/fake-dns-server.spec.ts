import { Resolver } from 'node:dns/promises';
import { connect } from 'node:net';

import { expectPendingThrough } from '../assert/expect-pending-through';
import { resourcesLeft } from '../testing/resources-left';
import { roundTrips } from '../testing/round-trips';
import { settledResources } from '../testing/settled-resources';
import { addressToBytes } from './address-to-bytes';
import { dockerDnsArgs } from './docker-dns-args';
import { FakeDnsServer } from './fake-dns-server';

/** The spec's resolvers: after the test their queries are cancelled (`cancel()`), otherwise a query to a silent server lives until the ceiling. */
const resolvers = new Set<Resolver>();

/** A c-ares resolver for a given server: one attempt, a ceiling of `timeout` ms. */
const resolverFor = (server: FakeDnsServer, timeout = 10_000): Resolver => {
  const resolver = new Resolver({ timeout, tries: 1 });
  resolver.setServers([server.address]);
  resolvers.add(resolver);
  return resolver;
};

/** An A query over TCP by hand: c-ares goes to TCP only on truncation, and the server's TCP path must be checked too. */
const queryOverTcp = (port: number, name: string): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const labels = name
      .split('.')
      .map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)]));
    const header = Buffer.from([0x12, 0x34, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0]);
    const message = Buffer.concat([header, ...labels, Buffer.from([0, 0, 1, 0, 1])]);
    const prefix = Buffer.alloc(2);
    prefix.writeUInt16BE(message.length, 0);
    const socket = connect(port, '127.0.0.1', () => socket.write(Buffer.concat([prefix, message])));
    let data = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      data = Buffer.concat([data, chunk]);
      if (data.length >= 2 && data.length >= 2 + data.readUInt16BE(0)) {
        socket.destroy();
        resolve(data.subarray(2));
      }
    });
    socket.on('error', reject);
  });

describe('FakeDnsServer', () => {
  let server: FakeDnsServer;
  let witness: FakeDnsServer;
  let baseline: Record<string, number>;

  beforeEach(async () => {
    baseline = await settledResources();
    server = await FakeDnsServer.start({ records: { 'api.test': ['10.1.2.3', '2001:db8::7'] } });
    witness = await FakeDnsServer.start({ records: { 'witness.test': ['10.9.9.9'] } });
  });

  afterEach(async () => {
    for (const resolver of resolvers) {
      resolver.cancel();
    }
    resolvers.clear();
    await server.close();
    await witness.close();
    // The test releases everything it opened, including the queries of its resolvers: a query to
    // a silent server held the jest worker until the resolver's ceiling (up to 120 s) after the file.
    expect(resourcesLeft(baseline, await settledResources())).toEqual({});
  });

  /** A window witness: the neighbouring server answered N times. */
  const witnessAnswers = (count: number): Promise<void> => {
    const resolver = resolverFor(witness);
    return roundTrips(count, () => resolver.resolve4('witness.test'));
  };

  it('returns the given addresses: A — IPv4, AAAA — IPv6; the case and the trailing dot do not matter', async () => {
    const resolver = resolverFor(server);
    expect(await resolver.resolve4('api.test')).toEqual(['10.1.2.3']);
    expect(await resolver.resolve6('API.test.')).toEqual(['2001:db8::7']);
    expect(server.queries()).toEqual([
      { name: 'api.test', type: 1, transport: 'udp' },
      { name: 'api.test', type: 28, transport: 'udp' },
    ]);
  });

  it('an unknown name — NXDOMAIN (ENOTFOUND); a name without addresses of the family — ENODATA', async () => {
    server.answer({ 'v4only.test': ['10.0.0.1'] });
    const resolver = resolverFor(server);
    await expect(resolver.resolve4('missing.test')).rejects.toMatchObject({ code: 'ENOTFOUND' });
    await expect(resolver.resolve6('v4only.test')).rejects.toMatchObject({ code: 'ENODATA' });
  });

  it('silence: the query arrived (an event), there is no answer while the neighbouring server answered 10 times', async () => {
    server.silence();
    const pending = resolverFor(server).resolve4('api.test');
    await server.waitForQueries(1);
    await expectPendingThrough(pending, witnessAnswers(10), 'resolve4 at a silent server');
    expect(server.queries()).toHaveLength(1);
    pending.catch(() => undefined);
  });

  it('silence: a resolver with a ceiling gets ETIMEOUT, not an answer', async () => {
    server.silence();
    await expect(resolverFor(server, 200).resolve4('api.test')).rejects.toMatchObject({ code: 'ETIMEOUT' });
    expect(server.queries().length).toBeGreaterThanOrEqual(1);
  });

  it('respond after silence — it answers again', async () => {
    server.silence();
    await expect(resolverFor(server, 100).resolve4('api.test')).rejects.toMatchObject({ code: 'ETIMEOUT' });
    server.respond();
    expect(await resolverFor(server).resolve4('api.test')).toEqual(['10.1.2.3']);
  });

  it('delay: the answer is delayed while the neighbouring server answered 10 times; a small delay — a correct answer', async () => {
    server.delay(60_000);
    const pending = resolverFor(server, 120_000).resolve4('api.test');
    await server.waitForQueries(1);
    await expectPendingThrough(pending, witnessAnswers(10), 'resolve4 at a slow server');
    pending.catch(() => undefined);
    server.delay(5);
    expect(await resolverFor(server).resolve4('api.test')).toEqual(['10.1.2.3']);
  });

  it('TCP: the same port, an answer with the length in front', async () => {
    const response = await queryOverTcp(server.port, 'api.test');
    expect(response.readUInt16BE(0)).toBe(0x1234);
    expect(response.readUInt16BE(2) & 0x000f).toBe(0);
    expect(response.readUInt16BE(6)).toBe(1);
    expect([...response.subarray(-4)]).toEqual([10, 1, 2, 3]);
    expect(server.queries()).toEqual([{ name: 'api.test', type: 1, transport: 'tcp' }]);
  });

  it('answer: not an address — a refusal right away, not "no record"', () => {
    expect(() => server.answer({ 'x.test': ['10.0.0.256'] })).toThrow('not an IPv4/IPv6 address');
  });

  it('waitForQueries after close — a refusal, not an eternal wait', async () => {
    const waiting = server.waitForQueries(5);
    await server.close();
    await expect(waiting).rejects.toThrow('the DNS server is closed');
    await expect(server.waitForQueries(1)).rejects.toThrow('the DNS server is closed');
  });

  it('close: deferred answers, TCP connections and sockets are released', async () => {
    const baseline = await settledResources();
    const probe = await FakeDnsServer.start({ records: { 'a.test': ['10.0.0.1'] } });
    probe.delay(60_000);
    const resolver = resolverFor(probe, 120_000);
    const pending = resolver.resolve4('a.test');
    pending.catch(() => undefined);
    await probe.waitForQueries(1);
    const tcp = connect(probe.port, '127.0.0.1');
    tcp.on('error', () => undefined);
    await new Promise((resolve) => tcp.once('connect', resolve));
    const tcpClosed = new Promise((resolve) => tcp.once('close', resolve));
    await probe.close();
    await tcpClosed;
    resolver.cancel();
    await expect(pending).rejects.toMatchObject({ code: 'ECANCELLED' });
    expect(await settledResources()).toEqual(baseline);
  });
});

describe('addressToBytes', () => {
  it.each([
    ['1.2.3.4', [1, 2, 3, 4]],
    ['::1', [...Array(15).fill(0), 1]],
    ['2001:db8::7', [0x20, 0x01, 0x0d, 0xb8, ...Array(11).fill(0), 7]],
    ['::ffff:10.0.0.1', [...Array(10).fill(0), 0xff, 0xff, 10, 0, 0, 1]],
    ['fe80::1:2', [0xfe, 0x80, ...Array(10).fill(0), 0, 1, 0, 2]],
  ])('%s', (address, bytes) => {
    expect([...addressToBytes(address)]).toEqual(bytes);
  });

  it('not an address — a refusal', () => {
    expect(() => addressToBytes('example.test')).toThrow(TypeError);
  });
});

describe('dockerDnsArgs', () => {
  it("by default — 127.0.0.1 inside the container, without options and without the host's search domains", () => {
    expect(dockerDnsArgs()).toEqual(['--dns', '127.0.0.1', '--dns-search', '.']);
    expect(dockerDnsArgs({ search: [] })).toEqual(['--dns', '127.0.0.1', '--dns-search', '.']);
  });

  it('our own search domains — only they', () => {
    expect(dockerDnsArgs({ search: ['corp.test', 'svc.test'] })).toEqual([
      '--dns',
      '127.0.0.1',
      '--dns-search',
      'corp.test',
      '--dns-search',
      'svc.test',
    ]);
  });

  it('resolv.conf options and our own address', () => {
    expect(dockerDnsArgs({ nameserver: '10.255.255.1', timeoutSeconds: 1, attempts: 2 })).toEqual([
      '--dns',
      '10.255.255.1',
      '--dns-option',
      'timeout:1',
      '--dns-option',
      'attempts:2',
      '--dns-search',
      '.',
    ]);
  });

  it('not an IP and non-positive numbers — a refusal', () => {
    expect(() => dockerDnsArgs({ nameserver: 'dns.test' })).toThrow(TypeError);
    expect(() => dockerDnsArgs({ attempts: 0 })).toThrow(RangeError);
    expect(() => dockerDnsArgs({ timeoutSeconds: 1.5 })).toThrow(RangeError);
  });
});
