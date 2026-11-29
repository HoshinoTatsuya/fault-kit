import { nextTurn } from '../assert/next-turn';
import { activeResources } from './active-resources';

/**
 * The process resources after the requests have settled (ConnectWrap lives until
 * the next turn after 'connect'): `ready` — the event "the external sides
 * reached the expected state", then two loop turns.
 */
export const settledResources = async (
  ready: PromiseLike<unknown> = Promise.resolve(),
): Promise<Record<string, number>> => {
  await ready;
  await nextTurn();
  await nextTurn();
  return activeResources();
};
