export interface SchemaProblem {
  path: string;
  message: string;
}

export type Add = (path: string, message: string) => void;

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function str(add: Add, obj: Record<string, unknown>, key: string, path: string): void {
  if (typeof obj[key] !== 'string' || (obj[key] as string).length === 0) add(`${path}${key}`, `${key} must be a non-empty string.`);
}

export function num(add: Add, obj: Record<string, unknown>, key: string, path: string, min = -Infinity): void {
  const v = obj[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) add(`${path}${key}`, `${key} must be a number${min > -Infinity ? ` of at least ${min}` : ''}.`);
}

export function arr(add: Add, obj: Record<string, unknown>, key: string, path: string): unknown[] {
  const v = obj[key];
  if (!Array.isArray(v)) {
    add(`${path}${key}`, `${key} must be a list.`);
    return [];
  }
  return v;
}

export function bool(add: Add, obj: Record<string, unknown>, key: string, path: string): void {
  if (typeof obj[key] !== 'boolean') add(`${path}${key}`, `${key} must be true or false.`);
}
