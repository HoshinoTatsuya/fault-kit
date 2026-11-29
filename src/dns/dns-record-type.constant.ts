import { deepFreeze } from '../deep-freeze';

/** Record types the server answers with addresses. Other types get an answer without records. */
export const DNS_RECORD_TYPE = deepFreeze({ A: 1, AAAA: 28 } as const);
