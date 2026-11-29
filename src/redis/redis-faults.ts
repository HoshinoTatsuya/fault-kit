import { assertPauseArgs } from './assert-pause-args';
import { hostOf } from './host-of';
import { parseClientList } from './parse-client-list';
import type { RedisClientFilter } from './redis-client-filter.type';
import type { RedisCommander } from './redis-commander.type';
import { RedisPause } from './redis-pause';
import type { RedisPauseMode } from './redis-pause-mode.type';

/**
 * Redis server failures through an administrative connection: a pause of all
 * clients and breaking selected ones. The `admin` connection is separate from the client
 * under test: it is not broken itself and does not get into the filter.
 */
export class RedisFaults {
  public constructor(private readonly _admin: RedisCommander) {}

  /**
   * `CLIENT PAUSE ms mode`: the server is alive, connections are open, commands are not
   * executed — this is what a long fork for a snapshot, a failover, an overload look like.
   * The mode is required: `all` also stops the administrative
   * connection itself and cannot be lifted early (`unpause()` and `await using` wait for the whole
   * pause); `write` is lifted right away (see `REDIS_PAUSE_MODE`).
   */
  public async pause(ms: number, mode: RedisPauseMode): Promise<RedisPause> {
    assertPauseArgs(ms, mode);
    await this._admin.call('CLIENT', 'PAUSE', ms, mode);
    return new RedisPause(this._admin, mode, ms);
  }

  /**
   * Break clients matching the filter (`CLIENT KILL ID` for each) —
   * like a server restart or a balancer resetting connections. Returns the ids of
   * the broken ones in ascending order. The administrative connection is never
   * broken: `CLIENT KILL ID` defaults to `SKIPME yes`, the server itself does not
   * kill the caller (our own check next to it would be a second barrier that cannot
   * be told apart by a mutation — the spec checks the server's behaviour). An empty
   * filter and an empty string in a condition are a refusal: "break everyone" is written
   * explicitly as a condition. `ip` — without a port; IPv6 — with square brackets or without
   * (`'::1'` and `'[::1]'`), `addr` — as `CLIENT LIST` prints it
   * (`[::1]:59086`).
   */
  public async killClients(filter: RedisClientFilter): Promise<readonly number[]> {
    if (
      [filter.id, filter.name, filter.addr, filter.ip, filter.libName].every(
        (condition) => condition === undefined,
      )
    ) {
      throw new TypeError('the client filter is empty: set id, name, addr, ip or libName');
    }
    for (const [field, value] of Object.entries({
      name: filter.name,
      addr: filter.addr,
      ip: filter.ip,
      libName: filter.libName,
    })) {
      if (value !== undefined && (typeof value !== 'string' || value === '')) {
        // An empty string is not a condition: name '' would match all unnamed clients, that is, almost all of them.
        throw new TypeError(`${field} must be a non-empty string, got ${JSON.stringify(value)}`);
      }
    }
    // IPv6 can also be given in brackets, as CLIENT LIST prints it.
    const ip = filter.ip === undefined ? undefined : hostOf(`${filter.ip}:0`);
    const ids =
      filter.id === undefined ? undefined : typeof filter.id === 'number' ? [filter.id] : [...filter.id];
    if (ids !== undefined && (ids.length === 0 || !ids.every((id) => Number.isSafeInteger(id) && id >= 1))) {
      throw new TypeError(
        `client ids must be a non-empty list of positive integers, got ${JSON.stringify(filter.id)}`,
      );
    }
    const clients = parseClientList(String(await this._admin.call('CLIENT', 'LIST')));
    const malformed = clients.filter((client) => !/^\d+$/.test(client.id ?? ''));
    if (malformed.length > 0) {
      throw new Error(`CLIENT LIST returned a line without a numeric id: ${JSON.stringify(malformed[0])}`);
    }
    if (filter.libName !== undefined && clients.some((client) => !('lib-name' in client))) {
      throw new Error(
        "the server does not report the clients' lib-name (Redis older than 7.2): a filter by libName would silently find nobody",
      );
    }
    const victims = clients
      .filter((client) => ids === undefined || ids.includes(Number(client.id)))
      .filter((client) => filter.name === undefined || client.name === filter.name)
      .filter((client) => filter.addr === undefined || client.addr === filter.addr)
      .filter((client) => ip === undefined || hostOf(client.addr ?? '') === ip)
      .filter((client) => filter.libName === undefined || client['lib-name'] === filter.libName)
      .map((client) => Number(client.id));
    const killed: number[] = [];
    for (const id of victims) {
      if (Number(await this._admin.call('CLIENT', 'KILL', 'ID', id)) === 1) {
        killed.push(id);
      }
    }
    return Object.freeze(killed.sort((a, b) => a - b));
  }
}
