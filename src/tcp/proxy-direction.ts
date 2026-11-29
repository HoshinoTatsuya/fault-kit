import type { Socket } from 'node:net';

import type { ProxyQueueItem } from './proxy-queue-item.type';
import type { ProxyState } from './proxy-state.type';
import { QUEUE_HIGH_WATER_BYTES } from './queue-high-water.constant';

/**
 * One direction of a connection through the proxy: source events go into a queue,
 * from the queue into the sink, when the proxy is not frozen and the delay has expired.
 *
 * The queue is one and FIFO, the deadline of each event is "the arrival time + the CURRENT
 * delay": reducing the delay releases what accumulated right away and never
 * reorders events (a timer per chunk with its own delay would
 * reorder and corrupt the protocol stream). Closing the source is also
 * a queue event (`end` — FIN, `reset` — a break without FIN): a reply after
 * which the target closed the connection arrives in full and only then the FIN;
 * a frozen proxy does not transmit the close either.
 *
 * Backpressure: `write() === false` stops the transmission until 'drain'
 * (otherwise the whole queue would go into the socket's write buffer, and a freeze would not
 * hold back what had already been handed there); a queue larger than `QUEUE_HIGH_WATER_BYTES`
 * — the source is paused.
 */
export class ProxyDirection {
  private readonly _queue: ProxyQueueItem[] = [];
  private _queuedBytes = 0;
  private _timer: NodeJS.Timeout | undefined;
  private _sourceEnded = false;
  private _congested = false;
  private _disposed = false;
  private _final = false;
  private readonly _afterFinal: Array<() => void> = [];

  public constructor(
    private readonly _from: Socket,
    private readonly _to: Socket,
    private readonly _state: ProxyState,
    private readonly _onForwarded: (bytes: number) => void,
  ) {
    _from.on('data', (chunk: Buffer) => this._enqueue({ kind: 'data', chunk, arrivedAt: performance.now() }));
    _from.on('end', () => {
      this._sourceEnded = true;
      this._enqueue({ kind: 'end', arrivedAt: performance.now() });
    });
    _from.on('close', () => {
      if (!this._sourceEnded) {
        this._enqueue({ kind: 'reset', arrivedAt: performance.now() });
      }
    });
    _to.on('drain', () => {
      this._congested = false;
      this.pump();
    });
    _to.on('close', () => this.dispose());
  }

  /**
   * Run when the direction has said its last word: a FIN
   * or RST went to the sink, or the sink is closed. On it the proxy closes the side that
   * has no peer any more — after everything queued for it
   * has been delivered to it.
   */
  public afterFinal(callback: () => void): void {
    if (this._final) {
      callback();
    } else {
      this._afterFinal.push(callback);
    }
  }

  /** How many bytes of data are in the queue (not yet transmitted to the sink). */
  public get queuedBytes(): number {
    return this._queuedBytes;
  }

  /** Transmit everything that can be transmitted now; one timer for the rest. */
  public pump(): void {
    this._clearTimer();
    if (this._disposed || this._to.destroyed) {
      this.dispose();
      return;
    }
    while (this._queue.length > 0 && !this._state.frozen && !this._congested) {
      const head = this._queue[0] as ProxyQueueItem;
      const wait = head.arrivedAt + this._state.latencyMs - performance.now();
      if (wait > 0) {
        this._timer = setTimeout(() => this.pump(), Math.ceil(wait));
        break;
      }
      this._queue.shift();
      if (head.kind === 'data') {
        this._queuedBytes -= head.chunk.length;
        const length = head.chunk.length;
        // The count is by the fact of the write (a callback without an error): bytes handed to a target socket
        // that is not connected yet are transmitted nowhere if the connection fails.
        this._congested = !this._to.write(head.chunk, (error) => {
          if (error === undefined || error === null) {
            this._onForwarded(length);
          }
        });
      } else if (head.kind === 'end') {
        this._to.end();
        this._markFinal();
      } else {
        this._reset();
        return;
      }
    }
    this._updateFlow();
  }

  /** Drop the queue and the timer and transmit nothing more: the sink is closed or the connection is being broken. */
  public dispose(): void {
    this._disposed = true;
    this._clearTimer();
    this._queue.length = 0;
    this._queuedBytes = 0;
    this._markFinal();
  }

  private _enqueue(item: ProxyQueueItem): void {
    // After dispose the queue is not transmitted: pump sees _disposed and drops it again.
    if (item.kind === 'data') {
      this._queuedBytes += item.chunk.length;
    }
    this._queue.push(item);
    this.pump();
  }

  private _markFinal(): void {
    if (!this._final) {
      this._final = true;
      for (const callback of this._afterFinal.splice(0)) {
        callback();
      }
    }
  }

  private _reset(): void {
    // RST first, then dispose: dispose wakes afterFinal, and a FIN close must not get ahead of the RST.
    if (this._to.connecting) {
      this._to.destroy();
    } else {
      this._to.resetAndDestroy();
    }
    this.dispose();
  }

  private _updateFlow(): void {
    if (this._from.destroyed) {
      return;
    }
    if (this._state.frozen || this._congested || this._queuedBytes >= QUEUE_HIGH_WATER_BYTES) {
      this._from.pause();
    } else {
      this._from.resume();
    }
  }

  private _clearTimer(): void {
    clearTimeout(this._timer);
    this._timer = undefined;
  }
}
