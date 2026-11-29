import { deepFreeze } from '../deep-freeze';

/**
 * The DNS response codes (RFC 1035 §4.1.1) the server gives: the name exists — NOERROR,
 * the name does not exist — NXDOMAIN; not exactly one question — FORMERR; the operation code is not
 * QUERY — NOTIMP; the question class is not IN — REFUSED.
 */
export const DNS_RCODE = deepFreeze({ noError: 0, formErr: 1, nxDomain: 3, notImp: 4, refused: 5 } as const);
