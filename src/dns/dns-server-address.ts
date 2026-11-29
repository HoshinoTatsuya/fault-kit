import { isIPv6 } from 'node:net';

/** `host:port` for `Resolver.setServers`; IPv6 — in square brackets. */
export const dnsServerAddress = (host: string, port: number): string =>
  isIPv6(host) ? `[${host}]:${port}` : `${host}:${port}`;
