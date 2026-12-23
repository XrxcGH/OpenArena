import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { startOf, timeOf } from '../src/lib/time.js';

describe('times on the desk', () => {
  const at = '2027-03-13T21:05:00.000Z';

  it('follow the event zone and the clock style of the computer', () => {
    expect(timeOf(at, 'America/Los_Angeles', false, 'en-US')).toMatch(/^1:05\sPM$/);
    expect(timeOf(at, 'America/Los_Angeles', false, 'de-DE')).toBe('13:05');
    expect(timeOf(at, 'America/Los_Angeles', true, 'de-DE')).toBe('Sat 13:05');
    expect(timeOf('', undefined)).toBe('');
  });

  it('name the day of a start that is not today by the event clock', () => {
    const show = (now: string) => startOf(at, 'America/Los_Angeles', Date.parse(now), 'de-DE');
    expect(show('2027-03-14T07:59:00.000Z')).toBe('13:05');
    expect(show('2027-03-13T07:59:00.000Z')).toBe('Sat, Mar 13, 13:05');
    expect(startOf('', undefined, 0)).toBe('');
  });

  it('no page forces a 12 hour clock on a computer set to 24 hours', () => {
    const src = fileURLToPath(new URL('../src', import.meta.url));
    const forced = readdirSync(src, { recursive: true })
      .map(String)
      .filter((f) => /\.tsx?$/.test(f))
      .flatMap((f) => readFileSync(join(src, f), 'utf8').split('\n').filter((l) => l.includes("'en-US'") && l.includes('hour:') && !l.includes("hourCycle: 'h23'")).map((l) => `${f}: ${l.trim()}`));
    expect(forced).toEqual([]);
  });
});
