/**
 * What stayed open beyond the base: "type → how many more". What decreased does not
 * count: the base taken at the start of the file contains runner resources (jest channels and
 * child processes) that close by themselves while the tests run.
 */
export const resourcesLeft = (
  baseline: Readonly<Record<string, number>>,
  now: Readonly<Record<string, number>>,
): Record<string, number> => {
  const left: Record<string, number> = {};
  for (const [kind, count] of Object.entries(now)) {
    const grown = count - (baseline[kind] ?? 0);
    if (grown > 0) {
      left[kind] = grown;
    }
  }
  return left;
};
