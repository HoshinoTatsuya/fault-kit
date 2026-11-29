/** Where to listen and what to answer. By default — a free 127.0.0.1 port, no records (any name gets NXDOMAIN). */
export interface FakeDnsServerOptions {
  readonly host?: string;
  /** 0 — a free port, the same one for UDP and TCP. 53 — for getaddrinfo in a container (see `dockerDnsArgs`). */
  readonly port?: number;
  /** Name → IPv4/IPv6 addresses. An A query returns the name's IPv4 addresses, AAAA — the IPv6 ones. */
  readonly records?: Readonly<Record<string, readonly string[]>>;
  readonly ttlSeconds?: number;
}
