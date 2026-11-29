import { isIPv4, isIPv6 } from 'node:net';
import { valueText } from '../value-text';
import type { DockerDnsOptions } from './docker-dns-options.type';

/**
 * `docker run` arguments that point a container's getaddrinfo at
 * a given address. By default — 127.0.0.1 INSIDE the container: there the spec process
 * itself starts `FakeDnsServer` on port 53 and controls the answers
 * (silence, delay, addresses), and not a single packet leaves the container.
 *
 * The "DNS into nowhere" variant for an image where you cannot start your own server is
 * a `nameserver` with an address whose packets the network loses (a non-answering node
 * of a private network). It depends on the host network: where there is no route, the kernel answers
 * "unreachable" right away, and getaddrinfo fails instantly instead of hanging.
 *
 * The host's search domains do not get into the container: without `search` — `--dns-search .`.
 *
 * Works on the default bridge network (resolv.conf is written as is); in
 * a user-defined network docker answers with the built-in DNS 127.0.0.11 and
 * forwards the queries — the given address will be the upstream, not the first one.
 */
export const dockerDnsArgs = (options: DockerDnsOptions = {}): readonly string[] => {
  const nameserver = options.nameserver ?? '127.0.0.1';
  if (typeof nameserver !== 'string' || (!isIPv4(nameserver) && !isIPv6(nameserver))) {
    throw new TypeError(`the DNS server address must be an IP, got ${valueText(nameserver)}`);
  }
  const args = ['--dns', nameserver];
  for (const [option, value, min] of [
    ['timeout', options.timeoutSeconds, 1],
    ['attempts', options.attempts, 1],
    ['ndots', options.ndots, 0],
  ] as const) {
    if (value === undefined) {
      continue;
    }
    if (!Number.isSafeInteger(value) || value < min || (option === 'ndots' && value > 15)) {
      throw new RangeError(`${option} must be an integer no less than ${min}, got ${valueText(value)}`);
    }
    args.push('--dns-option', `${option}:${value}`);
  }
  const search = options.search ?? [];
  if (search.length === 0) {
    // Without our own list docker would pass the HOST's search domains to the container: on a cloud machine
    // getaddrinfo retried the name with their suffix after a refusal (silent.test.<region>.compute.internal)
    // — the set of queries and the wait time depended on the machine. `.` means "no search domains".
    args.push('--dns-search', '.');
  }
  for (const domain of search) {
    if (
      typeof domain !== 'string' ||
      !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i.test(domain)
    ) {
      throw new TypeError(`a search domain must be a DNS name, got ${valueText(domain)}`);
    }
    args.push('--dns-search', domain);
  }
  return Object.freeze(args);
};
