import { addressToBytes } from './address-to-bytes';
import type { DnsQuery } from './dns-query.type';
import { dnsRecordHeader } from './dns-record-header';
import { dnsSoaRecord } from './dns-soa-record';

/**
 * An answer to a query: a header with the same id and the RD flag of the query, the question as
 * is, records — with a pointer to the question name (0xC00C). TTL is in seconds.
 *
 * A negative answer (NXDOMAIN or NOERROR without records) carries an SOA in the authority
 * section (RFC 2308): by its minimum field the resolver caches the refusal, and
 * strict resolvers do not accept a refusal without it. The SOA owner is the question name,
 * minimum is the same TTL. `truncated` — the TC bit without records: the answer did not fit into
 * UDP, the client retries the query over TCP.
 */
export const buildDnsResponse = (
  query: DnsQuery,
  rcode: number,
  answers: readonly { readonly type: number; readonly address: string }[],
  ttlSeconds: number,
  options: { readonly truncated?: boolean } = {},
): Buffer => {
  const truncated = options.truncated === true;
  const records = truncated
    ? []
    : answers.map(({ type, address }) => {
        const data = addressToBytes(address);
        return Buffer.concat([dnsRecordHeader(type, ttlSeconds, data.length), data]);
      });
  const negative = !truncated && records.length === 0 && (rcode === 0 || rcode === 3);
  const authority = negative ? [dnsSoaRecord(ttlSeconds)] : [];
  const header = Buffer.alloc(12);
  header.writeUInt16BE(query.id, 0);
  // QR=1, the query opcode, AA=1, TC, RD as in the query, RA=1, the response code.
  header.writeUInt16BE(
    0x8000 |
      (query.flags & 0x7800) |
      0x0400 |
      (truncated ? 0x0200 : 0) |
      (query.flags & 0x0100) |
      0x0080 |
      rcode,
    2,
  );
  // The question is repeated as is: one (the first) or none (a query without a question).
  header.writeUInt16BE(query.question.length > 0 ? 1 : 0, 4);
  header.writeUInt16BE(records.length, 6);
  header.writeUInt16BE(authority.length, 8);
  return Buffer.concat([header, query.question, ...records, ...authority]);
};
