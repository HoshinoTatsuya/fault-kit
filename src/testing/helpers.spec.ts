import { createServer, type Server, type Socket } from 'node:net';

import { startEchoServer } from './echo-server';
import { loggedClient } from './logged-client';
import { pgTarget } from './pg-target';
import { redisTarget } from './redis-target';
import { roundTrips } from './round-trips';

/** The spec helpers themselves must not hang or distort: the assertions of the whole package rest on them. */
const serve = async (
  onSocket: (socket: Socket) => void,
): Promise<{ port: number; close(): Promise<void> }> => {
  const sockets: Socket[] = [];
  const server: Server = createServer((socket) => {
    sockets.push(socket);
    socket.on('error', () => undefined);
    onSocket(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('no port');
  }
  return {
    port: address.port,
    close: async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};

describe('spec helpers', () => {
  it('loggedClient: missing bytes and a close — a refusal with what arrived, not an eternal wait', async () => {
    const server = await serve((socket) => socket.end('abc'));
    try {
      const client = await loggedClient(server.port);
      await expect(client.receive(10)).rejects.toThrow('the connection is closed: 3 bytes of 10 arrived');
    } finally {
      await server.close();
    }
  });

  it('loggedClient: data is bytes; receive counts bytes, not characters', async () => {
    const payload = Buffer.from([0xff, 0x00, 0xd0, 0xb6]);
    const server = await serve((socket) => socket.write(payload));
    try {
      const client = await loggedClient(server.port);
      expect(await client.receive(4)).toBe(payload.toString());
      expect(client.bytes()).toEqual(payload);
      client.socket.destroy();
    } finally {
      await server.close();
    }
  });

  it('loggedClient: a connection failure is a refusal, not an eternal wait', async () => {
    const server = await serve(() => undefined);
    const { port } = server;
    await server.close();
    await expect(loggedClient(port)).rejects.toThrow(`connecting to 127.0.0.1:${port} failed`);
  });

  it('the echo server: parallel roundTrips — each gets the answer to ITS OWN frame; a close — a refusal of the waiters', async () => {
    const echo = await startEchoServer();
    const echoes = await Promise.all(Array.from({ length: 50 }, () => echo.roundTrip()));
    expect(echoes.every((one) => one.received === one.sent)).toBe(true);
    expect(new Set(echoes.map((one) => one.sent)).size).toBe(50);
    const pending = echo.roundTrip();
    await echo.close();
    await expect(pending).rejects.toThrow('the echo server witness is closed');
    await expect(echo.roundTrip()).rejects.toThrow('the echo server witness is closed');
  });

  it('roundTrips: the number is an integer no less than 1', async () => {
    await expect(roundTrips(0, async () => undefined)).rejects.toThrow('the number of witness calls');
    await expect(roundTrips(1.5, async () => undefined)).rejects.toThrow(RangeError);
  });

  it('test server addresses: IPv6 — without brackets, as net.connect expects', () => {
    const saved = { pg: process.env.PG_TEST_URL, redis: process.env.REDIS_TEST_URL };
    try {
      process.env.PG_TEST_URL = 'postgres://u:p@[::1]:6543/db';
      process.env.REDIS_TEST_URL = 'redis://[::1]:7000';
      expect({ pg: pgTarget(), redis: redisTarget() }).toEqual({
        pg: { url: 'postgres://u:p@[::1]:6543/db', host: '::1', port: 6543 },
        redis: { host: '::1', port: 7000 },
      });
    } finally {
      for (const [key, value] of [
        ['PG_TEST_URL', saved.pg],
        ['REDIS_TEST_URL', saved.redis],
      ] as const) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  });
});
