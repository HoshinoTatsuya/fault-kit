/** A query that reached the server — regardless of whether the server answered. */
export interface DnsQueryRecord {
  readonly name: string;
  readonly type: number;
  readonly transport: 'udp' | 'tcp';
}
