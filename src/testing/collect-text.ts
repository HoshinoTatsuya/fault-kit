import type { Readable } from 'node:stream';

/**
 * Accumulate the whole text of a UTF-8 stream. `setEncoding` decodes in a streaming way: a character
 * cut by a chunk boundary does not turn into two `�` (which is what
 * `chunk.toString()` on each chunk gives). Returns a reader of what has accumulated.
 */
export const collectText = (stream: Readable): (() => string) => {
  let text = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    text += chunk;
  });
  return () => text;
};
