/**
 * The client address from `CLIENT LIST` without a port. Redis prints IPv6 in brackets
 * (`addr=[::1]:59086` — checked on 7.4 and 8): the brackets are removed so that
 * `ip: '::1'` matches. IPv4 — `10.0.0.1:5000` → `10.0.0.1`.
 */
export const hostOf = (addr: string): string => {
  const host = addr.slice(0, Math.max(0, addr.lastIndexOf(':')));
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
};
