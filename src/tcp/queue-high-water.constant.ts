/**
 * How many bytes a direction keeps in the delay queue before it stops
 * reading the source. Without a ceiling a delay on a fast sender is unbounded
 * memory growth; with a ceiling — ordinary TCP backpressure.
 */
export const QUEUE_HIGH_WATER_BYTES = 1024 * 1024;
