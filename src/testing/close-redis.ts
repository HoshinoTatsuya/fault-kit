import type { Redis } from 'ioredis';

/**
 * Close an ioredis client so that neither a socket nor a timer remains after it:
 * QUIT and waiting for 'end' (the socket is closed).
 *
 * `disconnect()` will not do here. A client broken by the server
 * (`killClients`) is reconnected by ioredis; `disconnect()` at that time calls
 * `stream.end()` on an already closed socket and sets the `disconnectTimeout` timer
 * (2 s), which is cleared only by the 'close' event of that socket — and it has already
 * happened. The timer held the jest worker after the file, and jest removed it by force;
 * 'end' does not come at all in this case. That is why a reconnecting client
 * first waits for 'ready' and only then leaves with QUIT.
 *
 * Two cases when 'ready' never comes:
 * - `lazyConnect` without a single command (status `wait`): there is no socket —
 *   `disconnect()` closes right away, without a timer, and sends 'end';
 * - the server is unavailable (a frozen proxy, a closed port) and `retryStrategy`
 *   does not give up: waiting for 'ready' is bounded by `readyTimeoutMs`, after it —
 *   `disconnect()` (no more reconnects; the `disconnectTimeout` timer of
 *   the previous socket lives out its 2 s — that is better than an eternal wait).
 */
export const closeRedis = async (client: Redis, { readyTimeoutMs = 5_000 } = {}): Promise<void> => {
  if (client.status === 'end') {
    return;
  }
  if (client.status === 'wait') {
    const ended = new Promise((resolve) => client.once('end', resolve));
    client.disconnect();
    await ended;
    return;
  }
  if (client.status !== 'ready') {
    // 'end' instead of 'ready' — a client without reconnecting (retryStrategy returned null): there is nothing to close.
    const event = await new Promise<'ready' | 'end' | 'timeout'>((resolve) => {
      const ready = (): void => settle('ready');
      const end = (): void => settle('end');
      const timer = setTimeout(() => settle('timeout'), readyTimeoutMs);
      const settle = (name: 'ready' | 'end' | 'timeout'): void => {
        clearTimeout(timer);
        client.off('ready', ready);
        client.off('end', end);
        resolve(name);
      };
      client.on('ready', ready);
      client.on('end', end);
    });
    if (event === 'end') {
      return;
    }
    if (event === 'timeout') {
      client.disconnect();
      return;
    }
  }
  const ended = new Promise((resolve) => client.once('end', resolve));
  // A QUIT refusal (the server broke the connection before the reply) is a close too: then we wait for 'end'.
  await client.quit().catch(() => undefined);
  await ended;
};
