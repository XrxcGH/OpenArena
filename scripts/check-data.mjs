#!/usr/bin/env node
// Checks the shipped data with the compiled packages (run after the build),
// the way another app reading the published packages would see it:
// every built-in season pack validates against its program profile with a
// current digest, and every golden all-in-one log validates event by event.
//
// Usage: node scripts/check-data.mjs

import { readFileSync, readdirSync } from 'node:fs';
import { ProgramRegistry, parseNdjson, validateEnvelope } from '../packages/event-log/dist/index.js';
import { BUILTIN_PACK_FILES, BUILTIN_PROFILE_FILES, packDigest, validatePackForProfile, validateProfile } from '../packages/schemas/dist/index.js';

const root = new URL('../', import.meta.url);
const json = (path) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
const problems = [];

const profiles = new Map();
for (const file of BUILTIN_PROFILE_FILES) {
  const profile = json(`packages/schemas/data/profiles/${file}`);
  for (const p of validateProfile(profile)) problems.push(`profiles/${file}: ${p.path} ${p.message}`);
  profiles.set(profile.programId, profile);
}
for (const file of BUILTIN_PACK_FILES) {
  const pack = json(`packages/schemas/data/packs/${file}`);
  const profile = profiles.get(pack.programId);
  if (!profile) problems.push(`packs/${file}: no profile for "${pack.programId}".`);
  else for (const p of validatePackForProfile(pack, profile)) problems.push(`packs/${file}: ${p.path} ${p.message}`);
  if (pack.digest !== packDigest(pack)) problems.push(`packs/${file}: digest is out of date (npm run packs:digest).`);
}

const programs = new ProgramRegistry(profiles.keys());
const goldenDir = new URL('packages/event-log/fixtures/golden/', root);
const golden = readdirSync(goldenDir).filter((f) => f.endsWith('.ndjson'));
let events = 0;
for (const file of golden) {
  const parsed = parseNdjson(readFileSync(new URL(file, goldenDir), 'utf8'));
  for (const line of parsed.badLines) problems.push(`golden/${file}: line ${line} is not JSON.`);
  parsed.events.forEach((ev, i) => {
    events += 1;
    const result = validateEnvelope(ev, { programs, requireKnownType: true });
    for (const p of result.problems) problems.push(`golden/${file}: event ${i + 1}: ${p.path} ${p.message}`);
  });
}

if (problems.length > 0) {
  for (const line of problems) console.error(line);
  process.exit(1);
}
console.log(`Data check passed: ${BUILTIN_PROFILE_FILES.length} profiles, ${BUILTIN_PACK_FILES.length} packs, ${golden.length} golden logs (${events} events).`);
