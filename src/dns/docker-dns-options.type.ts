/**
 * The container's resolver. `timeoutSeconds` and `attempts` are resolv.conf options
 * (`timeout:N`, `attempts:N`): how long getaddrinfo waits for an answer to each
 * attempt and how many attempts it makes. Not set — the glibc defaults (5 s × 2).
 */
export interface DockerDnsOptions {
  readonly nameserver?: string;
  readonly timeoutSeconds?: number;
  readonly attempts?: number;
  /** `ndots:N` — how many dots a name must have to be tried as a full name first (0..15). */
  readonly ndots?: number;
  /** Search domains (`--dns-search`): a short name is completed with them in order. Not set or empty — no search domains (not the host's domains). */
  readonly search?: readonly string[];
}
