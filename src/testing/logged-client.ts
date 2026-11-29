import { connect, type Socket } from 'node:net';

/**
 * A TCP client with an event log: everything that happened to it (`error:<code>`,
 * `end`, `close`) is visible to an assertion. Data is accumulated as BYTES (`bytes()`;
 * `received()` — the same as a UTF-8 string): a binary protocol is not corrupted, and
 * `receive(n)` waits for n BYTES, not characters. If the connection closed before
 * n bytes arrived — a refusal with what arrived (not an eternal wait). A connection
 * failure is a refusal to create the client. `allowHalfOpen` — a client that
 * does not close itself after the peer's FIN.
 */
export const loggedClient = async (
  port: number,
  options: { readonly allowHalfOpen?: boolean } = {},
): Promise<{
  socket: Socket;
  events: string[];
  received(): string;
  bytes(): Buffer;
  receive(bytes: number): Promise<string>;
  closed: Promise<void>;
}> => {
  const socket = connect({ port, host: '127.0.0.1', allowHalfOpen: options.allowHalfOpen ?? false });
  const events: string[] = [];
  let data = Buffer.alloc(0);
  let finished = false;
  let waiters: Array<{ bytes: number; resolve(text: string): void; reject(error: Error): void }> = [];
  const settle = (): void => {
    waiters = waiters.filter((waiter) => {
      if (data.length >= waiter.bytes) {
        waiter.resolve(data.toString());
        return false;
      }
      if (finished) {
        waiter.reject(new Error(`the connection is closed: ${data.length} bytes of ${waiter.bytes} arrived`));
        return false;
      }
      return true;
    });
  };
  socket.on('data', (chunk: Buffer) => {
    data = Buffer.concat([data, chunk]);
    settle();
  });
  socket.on('error', (error: NodeJS.ErrnoException) => events.push(`error:${error.code}`));
  socket.on('end', () => events.push('end'));
  const closed = new Promise<void>((resolve) =>
    socket.on('close', () => {
      events.push('close');
      finished = true;
      settle();
      resolve();
    }),
  );
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('close', () =>
      reject(new Error(`connecting to 127.0.0.1:${port} failed: ${events.join(', ')}`)),
    );
  });
  return {
    socket,
    events,
    closed,
    received: () => data.toString(),
    bytes: () => data,
    receive: (bytes) =>
      new Promise<string>((resolve, reject) => {
        waiters.push({ bytes, resolve, reject });
        settle();
      }),
  };
};
