/**
 * Canonical JSON in the shape of RFC 8785 (JCS): object keys sorted by UTF-16
 * code units, no whitespace, and numbers in ECMAScript's shortest form, which
 * JSON.stringify already produces. Used for signatures and for byte-identical
 * state on replay.
 *
 * `undefined` object members are dropped, as JSON.stringify drops them.
 * Non-finite numbers are refused, because JSON cannot carry them.
 */
export function canonicalize(value: unknown): string {
  return write(value);
}

function write(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError('Canonical JSON cannot hold a non-finite number.');
      return JSON.stringify(value);
    case 'string':
      return JSON.stringify(value);
    case 'object': {
      if (Array.isArray(value)) {
        return `[${value.map((item) => (item === undefined ? 'null' : write(item))).join(',')}]`;
      }
      const obj = value as Record<string, unknown>;
      const keys = Object.keys(obj)
        .filter((key) => obj[key] !== undefined)
        .sort(compareUtf16);
      return `{${keys.map((key) => `${JSON.stringify(key)}:${write(obj[key])}`).join(',')}}`;
    }
    default:
      throw new TypeError(`Canonical JSON cannot hold a ${typeof value}.`);
  }
}

function compareUtf16(a: string, b: string): number {
  // JavaScript string comparison is by UTF-16 code units, which is what JCS asks for.
  return a < b ? -1 : a > b ? 1 : 0;
}
