import { PassThrough } from 'node:stream';

import { expectPendingThrough } from '../assert/expect-pending-through';
import { nextTurn } from '../assert/next-turn';
import { LineReader } from './line-reader';
import { waitForLine } from './wait-for-line';

describe('LineReader and waitForLine: one reader with a buffer', () => {
  it('two lines in one chunk: the second wait after the first one sees the second line', async () => {
    const stream = new PassThrough();
    const first = waitForLine(stream, 'ready');
    stream.write('ready\ndone\n');
    expect(await first).toBe('ready');
    expect(await waitForLine(stream, 'done')).toBe('done');
  });

  it('a line that arrived between two waits is not lost', async () => {
    const stream = new PassThrough();
    const first = waitForLine(stream, 'a');
    stream.write('a\n');
    await first;
    stream.write('b\n');
    await nextTurn();
    expect(await waitForLine(stream, 'b')).toBe('b');
  });

  it('"did not print done" is not green when done was printed in the same chunk', async () => {
    const stream = new PassThrough();
    const first = waitForLine(stream, 'ready');
    stream.write('ready\ndone\n');
    await first;
    await expect(expectPendingThrough(waitForLine(stream, 'done'), { turns: 5 })).rejects.toThrow(
      "resolved with the value 'done'",
    );
  });

  it('the cursor: the matched line and all lines before it are read; the next one is searched after it', async () => {
    const stream = new PassThrough();
    const reader = LineReader.of(stream);
    stream.write('x 1\ny\nx 2\n');
    await nextTurn();
    expect(await reader.waitFor('y')).toBe('y');
    expect(await reader.waitFor('x')).toBe('x 2');
    stream.end();
    await expect(reader.waitFor('x 1')).rejects.toThrow('the stream ended without a line x 1');
  });

  it('a line in chunks, without a newline until the end of the stream — the last line is a line too', async () => {
    const stream = new PassThrough();
    const tail = waitForLine(stream, /^last \d+$/);
    stream.write('la');
    stream.write('st 4');
    stream.end('2');
    expect(await tail).toBe('last 42');
  });

  it('simultaneous waits — each gets its own line', async () => {
    const stream = new PassThrough();
    const reader = LineReader.of(stream);
    const term = reader.waitFor('term');
    const ready = reader.waitFor('ready');
    stream.write('ready 1\nterm 1\n');
    expect(await Promise.all([ready, term])).toEqual(['ready 1', 'term 1']);
  });

  it('the stream ended — a wait without a match gets a refusal with the last lines, a new one too', async () => {
    const stream = new PassThrough();
    const pending = waitForLine(stream, 'never');
    stream.end('1\n2\n3\n4\n5\n6\n');
    await expect(pending).rejects.toThrow('the stream ended without a line never; last: 2 | 3 | 4 | 5 | 6');
    await expect(waitForLine(stream, 'never')).rejects.toThrow('without a line never');
    expect(await waitForLine(stream, '6')).toBe('6');
  });

  /** A refusal or "hangs" — within 2 s: without 'close' a wait on a destroyed stream never ended. */
  const settleOrHang = async (pending: Promise<string>): Promise<string> => {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        pending.then(
          (line) => `line ${line}`,
          (error: Error) => `refusal: ${error.message}`,
        ),
        new Promise<string>((resolve) => {
          timer = setTimeout(() => resolve('hangs'), 2_000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  it('the stream was destroyed without an error (destroy) — the waits get a refusal, the last incomplete line is visible', async () => {
    const stream = new PassThrough();
    const waiting = waitForLine(stream, 'ready');
    stream.write('starting\npartial');
    await nextTurn();
    stream.destroy();
    expect(await settleOrHang(waiting)).toMatch(
      /^refusal: the stream was closed without a line ready; last: starting \| partial$/,
    );
    expect(await settleOrHang(waitForLine(stream, 'later'))).toMatch(/^refusal: the stream was closed/);
  });

  it('a reader set up on an already ended or destroyed stream — a refusal, not an eternal wait', async () => {
    const ended = new PassThrough();
    ended.end();
    ended.resume();
    await new Promise((resolve) => ended.once('end', resolve));
    expect(await settleOrHang(waitForLine(ended, 'x'))).toMatch(
      /^refusal: the stream ended before the subscription/,
    );
    const destroyed = new PassThrough();
    destroyed.destroy();
    expect(await settleOrHang(waitForLine(destroyed, 'x'))).toMatch(
      /^refusal: the stream ended before the subscription/,
    );
  });

  it('a stream error — a refusal with it', async () => {
    const stream = new PassThrough();
    const pending = waitForLine(stream, 'x');
    stream.destroy(new Error('the pipe broke'));
    await expect(pending).rejects.toThrow('the pipe broke without a line x');
  });

  it('a regular expression with the g flag matches every suitable line, not every other one', async () => {
    const stream = new PassThrough();
    const reader = LineReader.of(stream);
    stream.write('id 1\nid 2\n');
    await nextTurn();
    const pattern = /^id \d$/g;
    expect([await reader.waitFor(pattern), await reader.waitFor(pattern)]).toEqual(['id 1', 'id 2']);
  });

  it('onLine sees every line and consumes nothing; unsubscribing works', async () => {
    const stream = new PassThrough();
    const reader = LineReader.of(stream);
    const seen: string[] = [];
    const off = reader.onLine((line) => seen.push(line));
    stream.write('a\nb\n');
    await nextTurn();
    off();
    stream.write('c\n');
    await nextTurn();
    expect(seen).toEqual(['a', 'b']);
    expect(await reader.waitFor('a')).toBe('a');
  });

  it('one stream — one reader', () => {
    const stream = new PassThrough();
    expect(LineReader.of(stream)).toBe(LineReader.of(stream));
    expect(LineReader.of(new PassThrough())).not.toBe(LineReader.of(stream));
  });

  it('CRLF: the trailing \\r is removed — /^ready$/ matches', async () => {
    const stream = new PassThrough();
    const ready = waitForLine(stream, /^ready$/);
    stream.write('ready\r\nnext\r');
    stream.end();
    expect(await ready).toBe('ready');
    expect(await waitForLine(stream, /^next$/)).toBe('next');
  });

  it('no more unread lines than maxUnread: the oldest are dropped, the refusal names the number', async () => {
    const stream = new PassThrough();
    const reader = LineReader.of(stream);
    const total = LineReader.maxUnread + 3;
    stream.end(Array.from({ length: total }, (_, index) => `line ${index}`).join('\n'));
    await nextTurn();
    await expect(reader.waitFor(/^line 2$/)).rejects.toThrow('unread lines dropped above the ceiling: 3');
    expect(await reader.waitFor(/^line 3$/)).toBe('line 3');
  });

  it('the cursor: a line that matched a WAITING one makes the unread lines before it read too', async () => {
    const stream = new PassThrough();
    const reader = LineReader.of(stream);
    stream.write('early\n');
    await nextTurn();
    const late = reader.waitFor('late');
    stream.write('late\n');
    expect(await late).toBe('late');
    stream.end();
    await expect(reader.waitFor('early')).rejects.toThrow('without a line early');
  });

  it('a UTF-8 character cut by a chunk boundary is assembled: the line is found instead of turning into "�"', async () => {
    const stream = new PassThrough();
    const ready = waitForLine(stream, 'διακομιστης ετοιμος');
    const bytes = Buffer.from('διακομιστης ετοιμος\n');
    // The middle of the second letter: Greek "ι" is two bytes, the chunk ends on its first byte.
    stream.write(bytes.subarray(0, 3));
    await nextTurn();
    stream.write(bytes.subarray(3));
    expect(await ready).toBe('διακομιστης ετοιμος');
  });

  it('a pipe chunk boundary (64 KiB) inside a two-byte letter after long output — the wait for a non-ASCII line finds it', async () => {
    const stream = new PassThrough();
    const reader = LineReader.of(stream);
    const ready = reader.waitFor('ολα ετοιμα');
    // 65 530 + a newline + Greek "ο", "λ" of two bytes each = 65 535: the first chunk of 65 536 bytes ends
    // exactly on the first byte of "α".
    const filler = 'x'.repeat(65_530);
    const bytes = Buffer.from(`${filler}\nολα ετοιμα\n`);
    const cut = 65_536;
    expect(bytes.subarray(cut - 1, cut + 1)).toEqual(Buffer.from('α'));
    stream.write(bytes.subarray(0, cut));
    await nextTurn();
    stream.end(bytes.subarray(cut));
    expect(await ready).toBe('ολα ετοιμα');
  });

  it('the end of the stream right after a cut character — the tail is decoded, not lost', async () => {
    const stream = new PassThrough();
    const reader = LineReader.of(stream);
    const lines: string[] = [];
    reader.onLine((line) => lines.push(line));
    const bytes = Buffer.from('τελος');
    stream.write(bytes.subarray(0, 3));
    await nextTurn();
    stream.end(bytes.subarray(3));
    await expect(reader.waitFor('no such line')).rejects.toThrow('the stream ended');
    expect(lines).toEqual(['τελος']);
  });

  it('an empty pattern is refused: an empty substring would match the very first line', async () => {
    const stream = new PassThrough();
    stream.write('anything\n');
    await expect(waitForLine(stream, '')).rejects.toThrow('the line pattern is empty');
    await expect(LineReader.of(stream).waitFor('')).rejects.toThrow(TypeError);
    expect(await waitForLine(stream, 'anything')).toBe('anything');
  });

  it('a long line in small chunks is linear work: the thread time for chunks ~ as for one chunk', async () => {
    // A share, not a threshold in ms: the CPU time of THIS thread for 8 MiB in chunks of 8 KiB versus 8 MiB in one
    // chunk. The old joining `tail + chunk` and splitting the whole tail on each chunk gave a square: by
    // measurement — more than 100 times; the linear one — about 1–3 times. The ratio does not depend on the machine's speed.
    const text = 'y'.repeat(8 * 1024 * 1024);
    const cpu = (): number => {
      const usage = process.threadCpuUsage();
      return usage.user + usage.system;
    };
    const feed = (chunks: readonly string[]): number => {
      const stream = new PassThrough({ objectMode: true });
      const reader = LineReader.of(stream);
      const lines: number[] = [];
      reader.onLine((line) => lines.push(line.length));
      const started = cpu();
      for (const chunk of chunks) {
        stream.emit('data', chunk);
      }
      stream.emit('data', '\n');
      const spent = cpu() - started;
      expect(lines).toEqual([text.length]);
      return spent;
    };
    const step = 8 * 1024;
    const pieces = Array.from({ length: text.length / step }, (_, index) =>
      text.slice(index * step, (index + 1) * step),
    );
    const whole = Math.max(feed([text]), 1000);
    const chunked = feed(pieces);
    expect(chunked / whole).toBeLessThan(20);
  });
});
