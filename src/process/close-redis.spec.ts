import { Redis } from 'ioredis';

import { closeRedis } from '../testing/close-redis';

/**
 * The spec helper `closeRedis` on clients that will never become 'ready'.
 * Without a server: the process spec container runs without a network (`--network none`),
 * port 1 on 127.0.0.1 answers with a refusal. Here, not next to the helper:
 * specs with real reconnect timers run in a throwaway container.
 */
const settleOrHang = async (pending: Promise<void>, ms: number): Promise<string> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      pending.then(() => 'closed'),
      new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve('hangs'), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

describe('closeRedis: a client that will not become ready', () => {
  it('lazyConnect without a single command (status wait) — closed right away instead of waiting for ready', async () => {
    const client = new Redis({ host: '127.0.0.1', port: 1, lazyConnect: true });
    expect(client.status).toBe('wait');
    expect(await settleOrHang(closeRedis(client), 3_000)).toBe('closed');
    expect(client.status).toBe('end');
  });

  it('reconnects to an unavailable server — closed by the wait ceiling, no attempts after the close', async () => {
    let attempts = 0;
    const client = new Redis({
      host: '127.0.0.1',
      port: 1,
      retryStrategy: () => 20,
      maxRetriesPerRequest: null,
    });
    client.on('error', () => undefined);
    client.on('connecting', () => {
      attempts += 1;
    });
    expect(await settleOrHang(closeRedis(client), 10_000)).toBe('closed');
    const after = attempts;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(attempts).toBe(after);
    expect(client.status).not.toBe('ready');
  }, 20_000);
});
