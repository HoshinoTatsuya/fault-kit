/** A parsed query: everything needed to answer the first question. */
export interface DnsQuery {
  readonly id: number;
  readonly flags: number;
  /** The operation code from the header: 0 — an ordinary query (QUERY). */
  readonly opcode: number;
  /** How many questions the header declares (we answer only exactly one). */
  readonly questions: number;
  /** The name in lower case, without the trailing dot. */
  readonly name: string;
  readonly type: number;
  /** The question class: 1 — IN. */
  readonly qclass: number;
  /** How many bytes the client accepts over UDP: from the OPT record (EDNS0), without it — 512. */
  readonly udpSize: number;
  /** The raw bytes of the question section — the answer repeats it as is. */
  readonly question: Buffer;
}
