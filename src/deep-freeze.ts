/**
 * Freeze an exported value entirely, with nested objects,
 * arrays and functions (their properties), by ALL own keys — both
 * symbol and non-enumerable ones. `as const` is only a type: without freezing any
 * dependency of the consumer could rewrite the vocabulary for the whole process.
 *
 * A refusal at load time — for values that freezing does not protect:
 * a regular expression with the g or y flag (its `lastIndex` is shared mutable
 * state; without these flags `lastIndex` is not used), Set, Map, WeakSet,
 * WeakMap (freezing does not prevent `add`/`set`), Date (`setTime`), typed
 * arrays, ArrayBuffer and DataView (the bytes change, and a non-empty typed
 * array is not frozen at all).
 */
export function deepFreeze<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null || seen.has(value)) {
    return value;
  }
  seen.add(value);
  if (value instanceof RegExp && (value.global || value.sticky)) {
    throw new Error(`regular expression /${value.source}/${value.flags} in a frozen vocabulary: flag g or y`);
  }
  const mutable = [Set, Map, WeakSet, WeakMap, Date, ArrayBuffer, DataView].find(
    (kind) => value instanceof kind,
  );
  if (mutable !== undefined || ArrayBuffer.isView(value)) {
    throw new Error(
      `${(value as object).constructor.name} in a frozen vocabulary: freezing does not prevent changing its contents`,
    );
  }
  Object.freeze(value);
  for (const key of Reflect.ownKeys(value as object)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor !== undefined && 'value' in descriptor) {
      deepFreeze(descriptor.value, seen);
    }
  }
  return value;
}
