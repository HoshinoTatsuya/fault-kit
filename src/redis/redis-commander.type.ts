/**
 * The connection the administrative commands are run on: `ioredis`
 * (`Redis`, a `Cluster` node) or any client with the same `call`. The package does not import
 * `ioredis` — it is installed without it.
 */
export interface RedisCommander {
  call(command: string, ...args: Array<string | number>): Promise<unknown>;
}
