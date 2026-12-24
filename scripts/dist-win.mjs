#!/usr/bin/env node
// Builds the unsigned Windows installer (NSIS) and writes SHA256SUMS.txt next to it.
// Run after `npm run build` (npm run dist:win does both).
// scripts/test-update.mjs adds --version and --out, for two builds that never mix with a release.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { HOOK, hookProblem } from './update-hook.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const desktop = join(root, 'apps', 'desktop');
const { values: args } = parseArgs({ options: { version: { type: 'string' }, out: { type: 'string' } } });
const release = args.out ?? join(root, 'release');
const version = args.version ?? JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')).version;
const changed = [...(args.version ? [`-c.extraMetadata.version=${version}`] : []), ...(args.out ? [`-c.directories.output=${release}`] : [])];

const require = createRequire(join(desktop, 'package.json'));
const builderPkgPath = require.resolve('electron-builder/package.json');
const builderPkg = JSON.parse(readFileSync(builderPkgPath, 'utf8'));
const bin = typeof builderPkg.bin === 'string' ? builderPkg.bin : builderPkg.bin['electron-builder'];
const cli = join(dirname(builderPkgPath), bin);

// Before the installer is made, so none with the hook is ever in release/, and once more in the packaged app.
const checkHook = (file) => {
  const problem = hookProblem({ hooked: readFileSync(file).includes(HOOK), wanted: process.env.OPENARENA_UPDATE_TEST_BUILD === '1', version, out: args.out });
  if (!problem) return;
  console.error(problem);
  process.exit(1);
};
checkHook(join(desktop, 'dist', 'main.cjs'));

// The temporary beta icon is drawn by a script, so a fresh clone can build the installer.
if (!existsSync(join(desktop, 'build', 'icon.ico'))) spawnSync(process.execPath, [join(root, 'scripts', 'make-icon.mjs')], { stdio: 'inherit' });

// Releases are unsigned in the beta; never pick up a signing identity from the machine.
const env = { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' };
const r = spawnSync(process.execPath, [cli, '--win', 'nsis', '--x64', '--publish', 'never', '--projectDir', desktop, ...changed], { stdio: 'inherit', env, cwd: root });
if (r.status !== 0) {
  console.error('The Windows installer build failed. See the electron-builder output above.');
  process.exit(r.status ?? 1);
}

checkHook(join(release, 'win-unpacked', 'resources', 'app.asar'));

const prefix = `OpenArena-${version}-win-`;
const artifacts = readdirSync(release).filter((f) => f.startsWith(prefix) && f.endsWith('.exe'));
if (artifacts.length === 0) {
  console.error(`No installer named ${prefix}*.exe was found in release/.`);
  process.exit(1);
}
const lines = artifacts.map((f) => `${createHash('sha256').update(readFileSync(join(release, f))).digest('hex')}  ${f}`);
writeFileSync(join(release, 'SHA256SUMS.txt'), `${lines.join('\n')}\n`);
console.log(`Wrote release/SHA256SUMS.txt:\n${lines.join('\n')}`);
