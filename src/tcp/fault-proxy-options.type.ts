/** Where to proxy to and where to listen. By default the proxy listens on a free 127.0.0.1 port. */
export interface FaultProxyOptions {
  readonly host: string;
  readonly port: number;
  readonly listenHost?: string;
  readonly listenPort?: number;
}
