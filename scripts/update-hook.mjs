// The rule for the hook that takes updates from this computer: only scripts/test-update.mjs builds it, under a version
// no release has, and in a folder of its own.

/** The name that shows whether the hook is in a build. */
export const HOOK = 'OPENARENA_TEST_UPDATE_URL';

/** Why a build may not be packaged, or null. `wanted`: OPENARENA_UPDATE_TEST_BUILD is set. `out`: the --out folder, if given. */
export function hookProblem({ hooked, wanted, version, out }) {
  const testBuild = Boolean(out) && version.startsWith('99.');
  if ((hooked || wanted) && !testBuild) return 'The update test hook is only for scripts/test-update.mjs. Clear OPENARENA_UPDATE_TEST_BUILD, then run npm run dist:win again.';
  if (hooked && !wanted) return 'The packaged app has the update test hook in it. Build again.';
  return wanted && !hooked ? 'The test build has no update test hook in it.' : null;
}
