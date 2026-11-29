import { deepFreeze } from '../deep-freeze';

/** `LOCK TABLE` modes (the conflict table is in the Postgres documentation, "Table-Level Locks"). */
export const LOCK_MODE = deepFreeze({
  accessShare: 'ACCESS SHARE',
  rowShare: 'ROW SHARE',
  rowExclusive: 'ROW EXCLUSIVE',
  shareUpdateExclusive: 'SHARE UPDATE EXCLUSIVE',
  share: 'SHARE',
  shareRowExclusive: 'SHARE ROW EXCLUSIVE',
  exclusive: 'EXCLUSIVE',
  accessExclusive: 'ACCESS EXCLUSIVE',
} as const);
