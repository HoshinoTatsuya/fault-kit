import type { Readable } from 'node:stream';

import { LineReader } from './line-reader';

/**
 * The first unread line of a stream matching the pattern (a substring or
 * a regular expression) — the event "the process reached this point" instead of
 * a timed pause. All calls for one stream go through ONE reader with
 * a buffer (`LineReader.of`): consecutive waits see lines
 * that arrived between them or in the same chunk. Lines that arrived BEFORE the first
 * call for the stream are not visible — subscribe before the line can
 * appear. The stream ended earlier — a refusal with the last lines.
 */
export const waitForLine = (stream: Readable, match: string | RegExp): Promise<string> =>
  LineReader.of(stream).waitFor(match);
