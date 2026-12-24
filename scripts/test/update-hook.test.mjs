import { describe, expect, it } from 'vitest';
import { hookProblem } from '../update-hook.mjs';

describe('the update test hook', () => {
  const release = { version: '0.1.0-beta.12', out: undefined };
  const test = { version: '99.0.0-beta.9', out: 'release-update-test/a' };

  it('is refused in a release, also when the variable that adds it is still set', () => {
    expect(hookProblem({ ...release, hooked: false, wanted: false })).toBeNull();
    expect(hookProblem({ ...release, hooked: true, wanted: true })).toContain('OPENARENA_UPDATE_TEST_BUILD');
    expect(hookProblem({ ...release, hooked: true, wanted: false })).not.toBeNull();
    expect(hookProblem({ ...release, hooked: false, wanted: true })).not.toBeNull();
    // A version alone, or a folder alone, does not make it a test.
    expect(hookProblem({ version: test.version, out: undefined, hooked: true, wanted: true })).not.toBeNull();
    expect(hookProblem({ version: release.version, out: test.out, hooked: true, wanted: true })).not.toBeNull();
  });

  it('is in the one test build that asks for it, and not in the other', () => {
    expect(hookProblem({ ...test, hooked: true, wanted: true })).toBeNull();
    expect(hookProblem({ ...test, hooked: false, wanted: false })).toBeNull();
    expect(hookProblem({ ...test, hooked: true, wanted: false })).not.toBeNull();
    expect(hookProblem({ ...test, hooked: false, wanted: true })).not.toBeNull();
  });
});
