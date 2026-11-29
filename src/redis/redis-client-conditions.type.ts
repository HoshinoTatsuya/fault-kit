/**
 * The `killClients` client selection conditions; they are combined with AND. `name` is the
 * connection name (`CLIENT SETNAME`, in ioredis — `connectionName`), `addr` is
 * the client address `ip:port` as a whole, as `CLIENT LIST` prints it (IPv6 — in
 * brackets: `[::1]:59086`), `ip` is only the address without a port (all connections from
 * this address: the client port is ephemeral; IPv6 — with or without brackets),
 * `libName` is the client library name (Redis 7.2+). `id` is a non-empty list of
 * positive integers; string conditions are non-empty.
 */
export interface RedisClientConditions {
  readonly id?: number | readonly number[];
  readonly name?: string;
  readonly addr?: string;
  readonly ip?: string;
  readonly libName?: string;
}
