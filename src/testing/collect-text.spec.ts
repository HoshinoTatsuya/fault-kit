import { PassThrough } from 'node:stream';

import { collectText } from './collect-text';

describe('collectText (container output in runInContainer)', () => {
  it('a character cut by a chunk boundary is assembled instead of turning into "�"', async () => {
    const stream = new PassThrough();
    const text = collectText(stream);
    const bytes = Buffer.from('{"τελος":"ολα"}\n');
    for (let at = 0; at < bytes.length; at += 1) {
      stream.write(bytes.subarray(at, at + 1));
    }
    stream.end();
    await new Promise<void>((resolve) => stream.once('end', () => resolve()));
    expect(text()).toBe('{"τελος":"ολα"}\n');
  });
});
