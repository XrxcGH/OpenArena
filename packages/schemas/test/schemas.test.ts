import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_PACK_FILES,
  BUILTIN_PROFILE_FILES,
  checkTeamNumber,
  matchLengthSec,
  packDigest,
  periodAt,
  sha256Hex,
  validatePack,
  validateProfile,
  type ProgramProfile,
  type SeasonPack,
} from '../src/index.js';

const load = (path: string) => JSON.parse(readFileSync(new URL(`../data/${path}`, import.meta.url), 'utf8'));
const profiles = Object.fromEntries(
  BUILTIN_PROFILE_FILES.map((f) => {
    const p = load(`profiles/${f}`) as ProgramProfile;
    return [p.programId, p];
  }),
) as Record<string, ProgramProfile>;

describe('sha256', () => {
  it('matches node:crypto', () => {
    for (const input of ['', 'abc', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(1000), 'gear \u00e9 garden']) {
      expect(sha256Hex(input)).toBe(createHash('sha256').update(input, 'utf8').digest('hex'));
    }
  });
});

describe('built-in profiles', () => {
  it.each(BUILTIN_PROFILE_FILES)('%s validates', (file) => {
    expect(validateProfile(load(`profiles/${file}`))).toEqual([]);
  });

  it('checks team numbers with each program rule', () => {
    expect(checkTeamNumber(profiles.frc!, '25599').ok).toBe(true);
    expect(checkTeamNumber(profiles.frc!, '25600').ok).toBe(false);
    expect(checkTeamNumber(profiles.ftc!, '99999').ok).toBe(true);
    expect(checkTeamNumber(profiles.ftc!, '012').ok).toBe(false);
    expect(checkTeamNumber(profiles.ftc!, '123456').reason).toMatch(/1 to 5 digits/);
  });

  it('keeps robot control off for table play', () => {
    expect(profiles['table-play']!.robotControl.allowed).toBe(false);
  });
});

describe('built-in packs', () => {
  it.each(BUILTIN_PACK_FILES)('%s validates against its profile', (file) => {
    const pack = load(`packs/${file}`) as SeasonPack;
    const profile = profiles[pack.programId]!;
    const sideIds = profile.shape.kind === 'alliance' ? profile.shape.sides.map((s) => s.id) : undefined;
    expect(validatePack(pack, { sideIds })).toEqual([]);
  });

  it('gives match length and periods', () => {
    const pack = load('packs/demo-fictional-ftc.json') as SeasonPack;
    expect(matchLengthSec(pack)).toBe(158);
    expect(periodAt(pack, 29.9)?.id).toBe('auto');
    expect(periodAt(pack, 30)?.id).toBe('transition');
    expect(periodAt(pack, 158)).toBeNull();
  });

  it('digests stably and ignores the digest member', () => {
    const pack = load('packs/demo-fictional-ftc.json') as SeasonPack;
    const a = packDigest(pack);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(packDigest({ ...pack, digest: 'x' } as unknown as SeasonPack)).toBe(a);
  });
});

describe('pack validation problems', () => {
  const good = () => load('packs/demo-fictional-ftc.json') as Record<string, any>;

  it('refuses duplicate period ids and gaps', () => {
    const pack = good();
    pack.periods[1].id = 'auto';
    pack.periods[2].startSec = 40;
    const problems = validatePack(pack).map((p) => p.message);
    expect(problems.some((m) => m.includes('used twice'))).toBe(true);
    expect(problems.some((m) => m.includes('must start where'))).toBe(true);
  });

  it('refuses a bad owner reference and a missing total', () => {
    const pack = good();
    pack.scoringSchema.fields[4].credit.ownerField = 'nope';
    pack.scoringSchema.aggregates = pack.scoringSchema.aggregates.filter((a: { id: string }) => a.id !== 'total');
    const paths = validatePack(pack).map((p) => p.path);
    expect(paths).toContain('scoringSchema.fields.planterGears.credit.ownerField');
    expect(paths).toContain('scoringSchema.aggregates');
  });

  it('refuses a bracket slot that points forward', () => {
    const pack = good();
    pack.playoffFormats[1].matches[0].red = { winnerOf: 'M4' };
    expect(validatePack(pack).some((p) => p.message.includes('not an earlier match'))).toBe(true);
  });
});
