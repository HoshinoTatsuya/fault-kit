import { FaultProxy } from '../tcp/fault-proxy';

/**
 * "Redis answers slowly": a proxy to the server with a `latencyMs` delay in both
 * directions. The client connects to `proxy.host:proxy.port`; the delay can be
 * changed on the fly (`proxy.latency(ms)`), frozen (`freeze()`) — it is
 * an ordinary `FaultProxy`. Only this path becomes slow: other
 * clients and the administrative connection go directly.
 */
export const slowRedis = async (target: {
  readonly host: string;
  readonly port: number;
  readonly latencyMs: number;
}): Promise<FaultProxy> => {
  const proxy = await FaultProxy.start({ host: target.host, port: target.port });
  try {
    proxy.latency(target.latencyMs);
  } catch (error) {
    await proxy.close();
    throw error;
  }
  return proxy;
};
