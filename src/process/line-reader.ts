import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

import type { LineWaiter } from './line-waiter.type';

/**
 * One line reader per stream — with a buffer. The reader subscribes to the stream
 * on creation and reads it to the end: lines that arrived between two
 * waits or in the same chunk as the matched one are not lost (the old
 * `waitForLine` subscribed for each wait separately and lost everything that
 * came after the matched line).
 *
 * `waitFor(pattern)` is a cursor: it searches among UNread lines and counts the matched one and
 * all lines before it as read. Waits set at the same time
 * are served in the order they were set. `onLine` is an observer of
 * each line that consumes nothing.
 *
 * The stream ended, was closed without an error (`destroy()`) or had already ended before
 * the reader was created — waits without a match (and new ones) get a refusal with
 * the last lines; a stream error — a refusal with it. Lines are split by `\n`,
 * a trailing `\r` (CRLF) is removed. No more than `maxUnread` (10 000) unread lines are
 * kept: the oldest ones above the ceiling are dropped, and the wait refusal
 * says how many.
 *
 * Bytes are decoded as UTF-8 in a streaming way (`StringDecoder`): a character cut
 * by a pipe chunk boundary (64 KiB) is assembled from two chunks instead of turning
 * into two `�`. A tail without a newline is accumulated in chunks and joined once,
 * when the line ends: a long line is linear work, not quadratic.
 */
export class LineReader {
  /** The ceiling of unread lines: a chatty process without waits does not grow memory endlessly. */
  public static readonly maxUnread = 10_000;
  private static readonly _byStream = new WeakMap<Readable, LineReader>();
  private readonly _unread: string[] = [];
  private _dropped = 0;
  private readonly _recent: string[] = [];
  private readonly _waiters: LineWaiter[] = [];
  private readonly _listeners = new Set<(line: string) => void>();
  private readonly _partial: string[] = [];
  private readonly _decoder = new StringDecoder('utf8');
  private _finished: Error | undefined;

  private constructor(stream: Readable) {
    stream.on('data', (chunk: Buffer | string) => {
      // A stream with setEncoding gives already decoded strings; bytes go through the decoder.
      this._consume(typeof chunk === 'string' ? chunk : this._decoder.write(chunk));
    });
    stream.on('end', () => this._close(new Error('the stream ended')));
    stream.on('error', (error: Error) => this._finish(error));
    // A stream destroyed without an error (`destroy()`) sends only 'close': without it
    // the waits would never end. After 'end'/'error' it is already finished.
    stream.on('close', () => this._close(new Error('the stream was closed')));
    if (stream.readableEnded || stream.destroyed) {
      // The end has already come before the subscription: there will be no more events.
      this._finish(new Error('the stream ended before the subscription'));
    }
  }

  /** The last incomplete line is a line too; then a refusal to all waits. */
  private _close(cause: Error): void {
    if (this._finished !== undefined) {
      return;
    }
    this._consume(this._decoder.end());
    if (this._partial.length > 0) {
      this._push(this._partial.join('').replace(/\r$/, ''));
      this._partial.length = 0;
    }
    this._finish(cause);
  }

  /** The stream's reader: the first call creates it and subscribes it to the stream, the following ones return the same. */
  public static of(stream: Readable): LineReader {
    let reader = LineReader._byStream.get(stream);
    if (reader === undefined) {
      reader = new LineReader(stream);
      LineReader._byStream.set(stream, reader);
    }
    return reader;
  }

  /** The first unread line matching the pattern (a substring or a regular expression). */
  public waitFor(match: string | RegExp): Promise<string> {
    if (match === '') {
      // An empty substring is contained in any line: such a wait "matches" the very first line of output.
      return Promise.reject(new TypeError('the line pattern is empty: it would match any line'));
    }
    // Without the g and y flags: for such an expression `test` remembers lastIndex, and the same line would match every other time.
    const pattern =
      typeof match === 'string' ? match : new RegExp(match.source, match.flags.replaceAll(/[gy]/g, ''));
    const matches = (line: string): boolean =>
      typeof pattern === 'string' ? line.includes(pattern) : pattern.test(line);
    const at = this._unread.findIndex(matches);
    if (at >= 0) {
      return Promise.resolve(this._unread.splice(0, at + 1)[at] as string);
    }
    if (this._finished !== undefined) {
      return Promise.reject(this._failure(match, this._finished));
    }
    return new Promise<string>((resolve, reject) => this._waiters.push({ match, matches, resolve, reject }));
  }

  /** Observe each line (consumes nothing); returns an unsubscribe function. */
  public onLine(listener: (line: string) => void): () => void {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  private _consume(text: string): void {
    let start = 0;
    for (let end = text.indexOf('\n'); end >= 0; end = text.indexOf('\n', start)) {
      this._partial.push(text.slice(start, end));
      this._push(this._partial.join('').replace(/\r$/, ''));
      this._partial.length = 0;
      start = end + 1;
    }
    if (start < text.length) {
      this._partial.push(text.slice(start));
    }
  }

  private _push(line: string): void {
    this._recent.push(line);
    if (this._recent.length > 5) {
      this._recent.shift();
    }
    for (const listener of this._listeners) {
      listener(line);
    }
    const at = this._waiters.findIndex((waiter) => waiter.matches(line));
    if (at < 0) {
      this._unread.push(line);
      if (this._unread.length > LineReader.maxUnread) {
        this._unread.shift();
        this._dropped += 1;
      }
      return;
    }
    const [waiter] = this._waiters.splice(at, 1);
    this._unread.length = 0;
    waiter?.resolve(line);
  }

  private _finish(cause: Error): void {
    if (this._finished !== undefined) {
      return;
    }
    this._finished = cause;
    for (const waiter of this._waiters.splice(0)) {
      waiter.reject(this._failure(waiter.match, cause));
    }
  }

  private _failure(match: string | RegExp, cause: Error): Error {
    const dropped = this._dropped > 0 ? `; unread lines dropped above the ceiling: ${this._dropped}` : '';
    return new Error(
      `${cause.message} without a line ${String(match)}; last: ${this._recent.join(' | ')}${dropped}`,
      { cause },
    );
  }
}
