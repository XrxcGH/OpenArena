import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SeasonPack } from '@openarena/schemas';
import { MESSAGES, formatClock, readClock, soundCuesBetween } from '@openarena/domain';

const pack = JSON.parse(readFileSync(new URL('../../../packages/schemas/data/packs/demo-fictional-ftc.json', import.meta.url), 'utf8')) as SeasonPack;

interface SurfaceClock {
  readClock: (pack: unknown, ms: number) => { displaySec: number; held: boolean; ended: boolean; period: { id: string } | null };
  cuesBetween: (pack: unknown, from: number, to: number) => Array<{ id: string }>;
  formatClock: (sec: number) => string;
}

describe('surface clock', () => {
  it('reads the same clock and cues as the core', async () => {
    const path = '../../../surfaces/shared/match-clock.js';
    const js = (await import(/* @vite-ignore */ path)) as SurfaceClock;
    for (let ms = 0; ms <= 160_000; ms += 250) {
      const a = readClock(pack, ms);
      const b = js.readClock(pack, ms);
      expect(b.displaySec).toBeCloseTo(a.displaySec, 9);
      expect(b.held).toBe(a.held);
      expect(b.ended).toBe(a.ended);
      expect(b.period?.id ?? null).toBe(a.period?.id ?? null);
      expect(js.formatClock(b.displaySec)).toBe(formatClock(a.displaySec));
    }
    expect(js.cuesBetween(pack, -10, 200).map((c) => c.id)).toEqual(soundCuesBetween(pack, -10, 200).map((c) => c.id));
  });

  it('says the offline line on the scorer tablet word for word', () => {
    const score = readFileSync(new URL('../../../surfaces/score/scorer.js', import.meta.url), 'utf8');
    expect(score).toContain(MESSAGES['aio.scoreOffline'].what);
  });
});
