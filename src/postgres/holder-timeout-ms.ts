import { TIMER_CEILING_MS } from '../timer-ceiling-ms.constant';
import { valueText } from '../value-text';

/**
 * The holder's opening and releasing ceiling from the options; by default
 * 10 000 ms. Above the Node timer ceiling — a refusal: `setTimeout` would set
 * 1 ms, and the holder would refuse right away, naming a ceiling it did not wait for.
 */
export const holderTimeoutMs = (timeoutMs = 10_000): number => {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > TIMER_CEILING_MS) {
    throw new RangeError(
      `timeoutMs must be an integer from 1 to ${TIMER_CEILING_MS} ms (the Node timer ceiling), got ${valueText(timeoutMs)}`,
    );
  }
  return timeoutMs;
};
