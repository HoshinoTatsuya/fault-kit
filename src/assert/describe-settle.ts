import { inspect } from 'node:util';

import type { SettleState } from './settle-state.type';

/** The outcome of settled work in words — for the assertion refusal text. The value — up to depth 4, in one line. */
export const describeSettle = (state: Exclude<SettleState<unknown>, { readonly kind: 'pending' }>): string =>
  state.kind === 'resolved'
    ? `resolved with the value ${inspect(state.value, { depth: 4, breakLength: Number.POSITIVE_INFINITY, compact: true })}`
    : `rejected: ${state.reason instanceof Error ? state.reason.message : inspect(state.reason)}`;
