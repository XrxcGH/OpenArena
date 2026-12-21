/**
 * The public season names the owner field of an owner-credited field, so a
 * scorer tablet can add nothing while that owner is None. Every other credit
 * stays `{ to }` only.
 */
import { describe, expect, it } from 'vitest';
import { publicSeason } from '../src/season.js';

describe('public season owner credit', () => {
  it.each([
    ['demo-fictional-ftc', 'planterGears', 'planterOwner'],
    ['ftc-2026-27-biobuzz', 'flowerElements', 'flowerOwner'],
  ])('%s names the owner field of %s', (packId, fieldId, ownerField) => {
    const fields = publicSeason('ftc', packId).pack?.scoringFields ?? [];
    expect(fields.find((f) => f.id === fieldId)?.credit).toEqual({ to: 'owner', ownerField });
    // The owner field is itself a choice on the same field scope.
    expect(fields.find((f) => f.id === ownerField)).toMatchObject({ scope: 'field', kind: 'choice' });
    for (const f of fields.filter((x) => x.credit.to !== 'owner')) expect(f.credit, f.id).toEqual({ to: f.credit.to });
  });

  it('gives no owner field on a pack with no owner credit', () => {
    for (const f of publicSeason('frc').pack?.scoringFields ?? []) {
      if (f.credit.to === 'owner') continue;
      expect(f.credit, f.id).not.toHaveProperty('ownerField');
    }
  });
});
