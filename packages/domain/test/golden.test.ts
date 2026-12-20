/**
 * Golden all-in-one logs, one per program, written by demo mode through the
 * event-log package. This test regenerates each log and compares it byte for
 * byte with the committed file under packages/event-log/fixtures/golden/.
 *
 * After an intended change, rewrite them with: npm run golden:update
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { demoEventNdjson, type DemoOptions } from '@openarena/event-log';
import type { ProgramProfile, SeasonPack } from '@openarena/schemas';
import { demoScenarioFor, packDemoOptions, type DemoScenarioOptions } from '../src/index.js';

const data = (path: string) => JSON.parse(readFileSync(new URL(`../../schemas/data/${path}`, import.meta.url), 'utf8'));
const goldenUrl = (program: string) => new URL(`../../event-log/fixtures/golden/${program}-all-in-one.ndjson`, import.meta.url);
const update = process.env.UPDATE_GOLDEN === '1';

/** 2026-06-13 09:00 at UTC-7: a made-up demo Saturday. */
const START_MS = Date.UTC(2026, 5, 13, 16, 0, 0);
const common = { startMs: START_MS, offsetMinutes: -420, writerVersion: '0.0.0-golden' };

interface Golden {
  program: string;
  profile: string;
  pack: string | null;
  options: Omit<DemoScenarioOptions, keyof typeof common>;
}

const GOLDEN: Golden[] = [
  { program: 'ftc', profile: 'ftc.json', pack: 'ftc-2026-27-biobuzz.json', options: { eventKey: 'demo-ftc-all-in-one', matchCount: 6, teamCount: 8, seed: 2627 } },
  { program: 'fictional', profile: 'fictional.json', pack: 'fictional-demo.json', options: { eventKey: 'demo-fictional-all-in-one', matchCount: 5, teamCount: 6, seed: 9001 } },
  { program: 'frc', profile: 'frc.json', pack: null, options: { eventKey: 'demo-frc-all-in-one', matchCount: 4, teamCount: 12, seed: 2026, matchSeconds: 150 } },
  { program: 'table-play', profile: 'table-play.json', pack: null, options: { eventKey: 'demo-table-play-all-in-one', matchCount: 4, teamCount: 8, seed: 4242, tables: 4, matchSeconds: 150 } },
];

function generate(g: Golden): string {
  const profile = data(`profiles/${g.profile}`) as ProgramProfile;
  const pack = g.pack ? (data(`packs/${g.pack}`) as SeasonPack) : null;
  const scenario = demoScenarioFor(profile, pack, { ...common, ...g.options });
  const options: DemoOptions = pack ? packDemoOptions(pack, scenario) : {};
  return demoEventNdjson(scenario, options);
}

describe('golden all-in-one logs', () => {
  it.each(GOLDEN.map((g) => [g.program, g] as const))('%s regenerates byte for byte', (_program, g) => {
    const text = generate(g);
    expect(generate(g)).toBe(text);
    const url = goldenUrl(g.program);
    if (update || !existsSync(url)) writeFileSync(url, text);
    expect(readFileSync(url, 'utf8'), 'Golden log changed. If intended, run npm run golden:update and review the diff.').toBe(text);
  });

  it('carries pack breakdowns that the evaluator scored, for programs with a pack', () => {
    for (const g of GOLDEN.filter((x) => x.pack)) {
      const finals = readFileSync(goldenUrl(g.program), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
        .filter((e) => e.type === 'score.final');
      expect(finals.length).toBe(g.options.matchCount);
      for (const f of finals) {
        expect(f.data.pack.breakdown).toBeDefined();
        for (const side of f.data.sides) expect(side.score).toBe(f.data.pack.aggregates[side.id].total);
      }
    }
  });
});
