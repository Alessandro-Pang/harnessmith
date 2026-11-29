import assert from 'node:assert/strict';

export function elementAt<T>(values: readonly T[], index: number): T {
  const value = values[index];
  assert(value !== undefined, `Expected an item at index ${index}`);
  return value;
}
