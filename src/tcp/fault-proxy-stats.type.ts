/**
 * Proxy counters since the start. Bytes are those TRANSMITTED further, not received:
 * during a freeze they do not grow although the client writes. Transmitted means a write into
 * the sink socket has completed (the write callback without an error): what was handed to a target
 * socket that never connected is not counted.
 */
export interface FaultProxyStats {
  /** Client connections accepted in total (including swallowed ones). */
  readonly accepted: number;
  /** Open client connections now. */
  readonly active: number;
  /** Connections swallowed by `blackholeNew()` since the start (cumulative, like `accepted`). */
  readonly blackholed: number;
  readonly bytesToUpstream: number;
  readonly bytesToClient: number;
  /** Bytes currently waiting in the direction queues (freeze, delay, backpressure). */
  readonly queuedToUpstream: number;
  readonly queuedToClient: number;
}
