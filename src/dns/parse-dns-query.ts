import type { DnsQuery } from './dns-query.type';
import { optUdpSize } from './opt-udp-size';

/**
 * Parse a DNS query (RFC 1035 §4.1): the header, the first question and, if
 * present, an OPT record (EDNS0, RFC 6891) in the additional section (in any position) —
 * from it the size of the UDP answer the client accepts (no less than 512). OPT is searched for
 * only when there is one question and there are no answer and authority sections (the query shape):
 * otherwise 512. A query without a question (QDCOUNT 0) is parsable — the server answers FORMERR. Name labels are without
 * compression (it is not sent in a query's question), a pointer is a parse refusal.
 * An unparsable query is `undefined`: the server leaves it without an answer and does not
 * count it.
 */
export const parseDnsQuery = (message: Buffer): DnsQuery | undefined => {
  if (message.length < 12) {
    return undefined;
  }
  if (message.readUInt16BE(4) === 0) {
    // A query without a question is parsable: the server answers FORMERR without a question section.
    return {
      id: message.readUInt16BE(0),
      flags: message.readUInt16BE(2),
      opcode: (message.readUInt16BE(2) >> 11) & 0x0f,
      questions: 0,
      name: '',
      type: 0,
      qclass: 0,
      udpSize: 512,
      question: Buffer.alloc(0),
    };
  }
  const labels: string[] = [];
  let offset = 12;
  for (;;) {
    const length = message[offset];
    if (length === undefined || length > 63) {
      return undefined;
    }
    offset += 1;
    if (length === 0) {
      break;
    }
    labels.push(message.toString('latin1', offset, offset + length));
    offset += length;
  }
  if (offset + 4 > message.length) {
    return undefined;
  }
  const optSize = optUdpSize(message, offset + 4);
  return {
    id: message.readUInt16BE(0),
    flags: message.readUInt16BE(2),
    opcode: (message.readUInt16BE(2) >> 11) & 0x0f,
    questions: message.readUInt16BE(4),
    name: labels.join('.').toLowerCase(),
    type: message.readUInt16BE(offset),
    qclass: message.readUInt16BE(offset + 2),
    udpSize: optSize === undefined ? 512 : Math.max(512, optSize),
    question: message.subarray(12, offset + 4),
  };
};
