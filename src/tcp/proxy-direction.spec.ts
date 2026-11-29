import { EventEmitter } from 'node:events';
import type { Socket } from 'node:net';

import { ProxyDirection } from './proxy-direction';
import type { ProxyState } from './proxy-state.type';
import { QUEUE_HIGH_WATER_BYTES } from './queue-high-water.constant';

/** A fake socket: a call log instead of a network. `writeResult` — what `write()` returns (false — the buffer is full). */
class FakeSocket extends EventEmitter {
  public destroyed = false;
  public connecting = false;
  public paused = false;
  public writeResult = true;
  public readonly calls: string[] = [];

  /** The error with which a write ends (the write callback) — as for a socket that never connected to the target. */
  public writeError: Error | undefined;

  public write(chunk: Buffer, done?: (error?: Error | null) => void): boolean {
    this.calls.push(`write:${chunk.toString()}`);
    done?.(this.writeError ?? null);
    return this.writeResult;
  }

  public end(): void {
    this.calls.push('end');
  }

  public resetAndDestroy(): void {
    this.calls.push('reset');
    this.destroyed = true;
  }

  public destroy(): void {
    this.calls.push('destroy');
    this.destroyed = true;
  }

  public pause(): void {
    this.paused = true;
  }

  public resume(): void {
    this.paused = false;
  }
}

const setup = (
  state: ProxyState = { frozen: false, latencyMs: 0 },
): { from: FakeSocket; to: FakeSocket; direction: ProxyDirection; forwarded: number[] } => {
  const from = new FakeSocket();
  const to = new FakeSocket();
  const forwarded: number[] = [];
  const direction = new ProxyDirection(from as unknown as Socket, to as unknown as Socket, state, (bytes) =>
    forwarded.push(bytes),
  );
  return { from, to, direction, forwarded };
};

describe('ProxyDirection (fake sockets)', () => {
  it('a write ended with an error (the target did not connect) — the bytes do not count as transmitted', () => {
    const { from, to, forwarded } = setup();
    to.writeError = new Error('ECONNREFUSED');
    from.emit('data', Buffer.from('lost'));
    expect([to.calls, forwarded]).toEqual([['write:lost'], []]);
  });

  it('data, then the source FIN — in the same order; the counter is the transmitted bytes', () => {
    const { from, to, forwarded } = setup();
    from.emit('data', Buffer.from('ab'));
    from.emit('data', Buffer.from('cde'));
    from.emit('end');
    from.emit('close', false);
    expect(to.calls).toEqual(['write:ab', 'write:cde', 'end']);
    expect(forwarded).toEqual([2, 3]);
  });

  it('a source break without FIN — RST to the sink AFTER the data sent earlier', () => {
    const { from, to } = setup();
    from.emit('data', Buffer.from('answer'));
    from.emit('close', true);
    expect(to.calls).toEqual(['write:answer', 'reset']);
  });

  it('a source break while the sink is still connecting — destroy (there is nowhere to send RST)', () => {
    const { from, to } = setup();
    to.connecting = true;
    from.emit('close', true);
    expect(to.calls).toEqual(['destroy']);
  });

  it('under a freeze neither data nor FIN nor RST go; a thaw delivers everything in order', () => {
    const state: ProxyState = { frozen: true, latencyMs: 0 };
    const { from, to, direction } = setup(state);
    from.emit('data', Buffer.from('x'));
    from.emit('end');
    expect(to.calls).toEqual([]);
    expect(from.paused).toBe(true);
    state.frozen = false;
    direction.pump();
    expect(to.calls).toEqual(['write:x', 'end']);
    expect(from.paused).toBe(false);
  });

  it('an RST under a freeze waits in the queue until the thaw', () => {
    const state: ProxyState = { frozen: true, latencyMs: 0 };
    const { from, to, direction } = setup(state);
    from.emit('close', true);
    expect(to.calls).toEqual([]);
    state.frozen = false;
    direction.pump();
    expect(to.calls).toEqual(['reset']);
  });

  it('write() === false stops the transmission until drain: one chunk goes into the socket buffer, not the whole queue', () => {
    const { from, to, direction } = setup();
    to.writeResult = false;
    from.emit('data', Buffer.from('1'));
    from.emit('data', Buffer.from('2'));
    from.emit('data', Buffer.from('3'));
    expect(to.calls).toEqual(['write:1']);
    expect(from.paused).toBe(true);
    expect(direction.queuedBytes).toBe(2);
    to.emit('drain');
    expect(to.calls).toEqual(['write:1', 'write:2']);
    to.writeResult = true;
    to.emit('drain');
    expect(to.calls).toEqual(['write:1', 'write:2', 'write:3']);
    expect(from.paused).toBe(false);
    expect(direction.queuedBytes).toBe(0);
  });

  it('the queue reached the ceiling — the source is paused; below the ceiling — it is read again', () => {
    const state: ProxyState = { frozen: false, latencyMs: 60_000 };
    const { from, direction } = setup(state);
    from.emit('data', Buffer.alloc(QUEUE_HIGH_WATER_BYTES - 1));
    expect(from.paused).toBe(false);
    from.emit('data', Buffer.alloc(1));
    expect(from.paused).toBe(true);
    expect(direction.queuedBytes).toBe(QUEUE_HIGH_WATER_BYTES);
    state.latencyMs = 0;
    direction.pump();
    expect(from.paused).toBe(false);
    expect(direction.queuedBytes).toBe(0);
    direction.dispose();
  });

  it('afterFinal: after a delivered FIN, after RST, after the sink is closed; data is not the last word', () => {
    const viaEnd = setup();
    const ended: string[] = [];
    viaEnd.direction.afterFinal(() => ended.push('final'));
    viaEnd.from.emit('data', Buffer.from('x'));
    expect(ended).toEqual([]);
    viaEnd.from.emit('end');
    expect(ended).toEqual(['final']);
    const viaReset = setup();
    const reset: string[] = [];
    viaReset.direction.afterFinal(() => reset.push(viaReset.to.calls.join(',')));
    viaReset.from.emit('close', true);
    expect(reset).toEqual(['reset']);
    const viaClose = setup();
    const closed: string[] = [];
    viaClose.direction.afterFinal(() => closed.push('final'));
    viaClose.to.emit('close', false);
    expect(closed).toEqual(['final']);
    const late: string[] = [];
    viaEnd.direction.afterFinal(() => late.push('right away'));
    expect(late).toEqual(['right away']);
  });

  it('the queue ceiling is exactly 1 MiB', () => {
    expect(QUEUE_HIGH_WATER_BYTES).toBe(1024 * 1024);
  });

  it('the sink is closed — the queue is dropped, nothing more is transmitted', () => {
    const state: ProxyState = { frozen: true, latencyMs: 0 };
    const { from, to, direction } = setup(state);
    from.emit('data', Buffer.from('lost'));
    to.emit('close', false);
    expect(direction.queuedBytes).toBe(0);
    state.frozen = false;
    from.emit('data', Buffer.from('after'));
    direction.pump();
    expect(to.calls).toEqual([]);
  });

  it('the sink is destroyed (before the close event) — the transmission does not go', () => {
    const { from, to } = setup();
    to.destroyed = true;
    from.emit('data', Buffer.from('x'));
    expect(to.calls).toEqual([]);
  });

  it('dispose: source events after it are ignored', () => {
    const { from, to, direction } = setup();
    direction.dispose();
    from.emit('data', Buffer.from('x'));
    from.emit('close', true);
    expect(to.calls).toEqual([]);
  });

  it('the source is destroyed — its stream is not touched', () => {
    const state: ProxyState = { frozen: true, latencyMs: 0 };
    const { from, direction } = setup(state);
    from.destroyed = true;
    from.paused = false;
    direction.pump();
    expect(from.paused).toBe(false);
  });

  describe('a delay by clocks the spec itself moves', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('a chunk goes out exactly when the delay expires, FIN after it; reducing the delay releases right away', () => {
      const state: ProxyState = { frozen: false, latencyMs: 100 };
      const { from, to, direction } = setup(state);
      from.emit('data', Buffer.from('a'));
      jest.advanceTimersByTime(50);
      from.emit('end');
      jest.advanceTimersByTime(49);
      expect(to.calls).toEqual([]);
      jest.advanceTimersByTime(1);
      expect(to.calls).toEqual(['write:a']);
      jest.advanceTimersByTime(49);
      expect(to.calls).toEqual(['write:a']);
      state.latencyMs = 0;
      direction.pump();
      expect(to.calls).toEqual(['write:a', 'end']);
    });

    it('the clock moved ahead while the queue waited under a freeze — after the thaw everything at once, in order', () => {
      const state: ProxyState = { frozen: true, latencyMs: 100 };
      const { from, to, direction } = setup(state);
      from.emit('data', Buffer.from('1'));
      from.emit('data', Buffer.from('2'));
      jest.advanceTimersByTime(500);
      expect(to.calls).toEqual([]);
      state.frozen = false;
      direction.pump();
      expect(to.calls).toEqual(['write:1', 'write:2']);
    });
  });
});
