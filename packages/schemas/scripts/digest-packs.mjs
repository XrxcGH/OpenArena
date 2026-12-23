#!/usr/bin/env node
// Recomputes every built-in pack's digest from the compiled package, changing only the digest line.
// Usage: npm run packs:digest, or node scripts/digest-packs.mjs [--check] after a build.

import { readFileSync, writeFileSync } from 'node:fs';
import { BUILTIN_PACK_FILES, packDigest } from '../dist/index.js';

const check = process.argv.includes('--check');
let stale = 0;
for (const file of BUILTIN_PACK_FILES) {
  const url = new URL(`../data/packs/${file}`, import.meta.url);
  const text = readFileSync(url, 'utf8');
  const digest = packDigest(JSON.parse(text));
  const line = /"digest":\s*"[0-9a-f]*"/;
  const next = line.test(text) ? text.replace(line, `"digest": "${digest}"`) : text.replace(/\n}\s*$/, `,\n  "digest": "${digest}"\n}\n`);
  if (next === text) continue;
  stale += 1;
  if (check) console.error(`${file}: digest is out of date.`);
  else {
    writeFileSync(url, next);
    console.log(`${file}: ${digest}`);
  }
}
if (check && stale > 0) process.exit(1);
if (stale === 0) console.log('Every pack digest is current.');
