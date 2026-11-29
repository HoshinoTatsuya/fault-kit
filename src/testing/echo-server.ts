import { connect, createServer, type Socket } from 'node:net';

/**
 * A TCP echo server on a free 127.0.0.1 port — a target for the proxy without external
 * dependencies and a window witness (`roundTrip()` — one echo over its own
 * connection). `whenConnections(n)` — the event "the server has exactly n connections":
 * the server side closes later than the client side, and a check of the process
 * resources without this event would see a foreign, not yet closed socket.
 */
export const startEchoServer = async (): Promise<{
  port: number;
  roundTrip(): Promise<{ sent: string; received: string }>;
  whenConnections(count: number): Promise<void>;
  close(): Promise<void>;
}> => {
  const sockets = new Set<Socket>();
  let waiters: Array<{ count: number; resolve(): void }> = [];
  const changed = (): void => {
    waiters = waiters.filter((waiter) => {
      if (sockets.size === waiter.count) {
        waiter.resolve();
        return false;
      }
      return true;
    });
  };
  const server = createServer((socket) => {
    sockets.add(socket);
    changed();
    socket.on('close', () => {
      sockets.delete(socket);
      changed();
    });
    socket.on('error', () => undefined);
    socket.pipe(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('the echo server has no port');
  }
  const whenConnections = (count: number): Promise<void> =>
    sockets.size === count
      ? Promise.resolve()
      : new Promise<void>((resolve) => waiters.push({ count, resolve }));
  const witness = connect(address.port, '127.0.0.1');
  // Each roundTrip sends a frame with its own number ("7\n") and waits for the echo of EXACTLY this frame: parallel
  // calls do not share an answer, and a foreign answer is visible (the resolution carries what was sent and received).
  // A break of the witness is a refusal to all waiters, not an eternal wait.
  const pendingEchoes = new Map<
    string,
    { resolve(echo: { sent: string; received: string }): void; reject(error: Error): void }
  >();
  let nextFrame = 0;
  let partial = '';
  let witnessClosed = false;
  // Frames are numbers (ASCII), but the decoding is streaming, as in all readers of the package: a chunk does not cut a character.
  witness.setEncoding('utf8');
  witness.on('data', (chunk: string) => {
    const frames = (partial + chunk).split('\n');
    partial = frames.pop() ?? '';
    for (const frame of frames) {
      pendingEchoes.get(frame)?.resolve({ sent: frame, received: frame });
      pendingEchoes.delete(frame);
    }
  });
  witness.on('error', () => undefined);
  witness.on('close', () => {
    witnessClosed = true;
    for (const waiter of pendingEchoes.values()) {
      waiter.reject(new Error('the echo server witness is closed'));
    }
    pendingEchoes.clear();
  });
  await new Promise<void>((resolve, reject) => {
    witness.once('connect', () => resolve());
    witness.once('close', () => reject(new Error('the witness did not connect to the echo server')));
  });
  await whenConnections(1);
  return {
    port: address.port,
    roundTrip: () => {
      if (witnessClosed) {
        return Promise.reject(new Error('the echo server witness is closed'));
      }
      nextFrame += 1;
      const frame = String(nextFrame);
      return new Promise<{ sent: string; received: string }>((resolve, reject) => {
        pendingEchoes.set(frame, {
          resolve: (echo) => resolve({ sent: frame, received: echo.received }),
          reject,
        });
        witness.write(`${frame}\n`);
      });
    },
    whenConnections,
    close: async () => {
      witness.destroy();
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};
