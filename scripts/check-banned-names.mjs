#!/usr/bin/env node
// Fails when the repository, or a commit message, names an event, organization,
// or venue OpenArena must not name, or uses a palette value OpenArena must not
// use. The list holds only truncated SHA-256 hashes, so the names never appear
// here. Also refuses code that branches on a program-name literal outside the
// profile loader and tests: programs are data, never code branches.
//
// With --authors, also fails when a commit in the range carries an author or
// committer address other than a GitHub noreply address, so no personal
// address reaches the public history. Use it before a push, on the new range.
//
// Usage: node scripts/check-banned-names.mjs [--commits <git range>] [--authors <git range>]

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';

const NAME_HASHES = new Set(["34cca7357994ca247aa8760e","bffbc9a90bc2ee55f928e80d","f521a39f63eeea1367f47c34","1cc93205b3b38d423e2a42f2","8fa0a29ab5e136b7c707a426","923fd6e76cc6f84848a0b754"]);
const PALETTE_HASHES = new Set(["8512693adc422d644ae6e494","ebacfd011668638a25dc2bbc","61e466188cbd19c32f88a9ab","e5177bfd8b2331d372d12326","af7213aa844cc31a367d1aac","2701c435c516e9d3f3bd8210","5fba040eba2ebe17b027780b","6cce61347394aad844e2d72c","f337ba7240e10c3fc86a1aba","f52a57ccfb94e588da1d0c48","2355da087c16894fba0b1517","48ebae0e345744ebc3d8bc46","e9d7b16a8ff4330aeb288568","437a67ef74b6d6132ec2688d","a9e22f3d7470133e03fc4c62","1a011bea9107f138486f8e42","fe10efa9604bb69e898076ca","454c49c8532c412bb1c08ca7","10ef1de1d19902bd4a8bce61","826b55c46561e6ff5b8fbde8","d70b76128928e09d6725e05c","098625588da1d5a5594f9fa3","25524df41f9d17ac4b253241","f9f9d99dc36bb4b8da2ccf0b","c4711e11838576cd513c43e6","dbf2d7a1c8da8ba4975b1e5e","7c3f56cf2406d33e9d860e03"]);

const BINARY = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.woff', '.woff2', '.ttf', '.otf', '.wav', '.mp3', '.ogg', '.mp4', '.zip', '.exe', '.dll', '.pdf']);
const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 24);

/** Words in order, with camelCase and letter-case runs split, lowercased. */
export function words(text) {
  return text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Every run of 1 to 4 consecutive words, joined without spaces, whose hash is on the list. */
export function bannedNameHits(text) {
  const w = words(text);
  const hits = [];
  for (let i = 0; i < w.length; i += 1) {
    let joined = '';
    for (let n = 0; n < 4 && i + n < w.length; n += 1) {
      joined += w[i + n];
      if (NAME_HASHES.has(hash(joined))) hits.push(i);
    }
  }
  return hits;
}

export function bannedPaletteHits(text) {
  const hits = [];
  for (const m of text.matchAll(/#[0-9a-fA-F]{6}\b/g)) if (PALETTE_HASHES.has(hash(m[0].toLowerCase()))) hits.push(m[0]);
  return hits;
}

const PROGRAM_BRANCH = /(?:===?|!==?)\s*['"](?:ftc|frc|fll)['"]|['"](?:ftc|frc|fll)['"]\s*(?:===?|!==?)|case\s+['"](?:ftc|frc|fll)['"]/;
const PROGRAM_BRANCH_ALLOWED = [/^packages\/schemas\/src\//, /\/test\//, /^scripts\//];

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

function checkFiles() {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', cwd: root })
    .split('\n')
    .filter(Boolean)
    .filter((f) => !BINARY.has(extname(f).toLowerCase()) && f !== 'package-lock.json');
  const problems = [];
  for (const file of files) {
    let text;
    try {
      text = readFileSync(join(root, file), 'utf8');
    } catch {
      continue;
    }
    // Check the path too.
    if (bannedNameHits(file).length) problems.push(`${file}: the file path uses a name OpenArena must not use.`);
    text.split('\n').forEach((line, i) => {
      if (bannedNameHits(line).length) problems.push(`${file}:${i + 1}: names an event, organization, or venue OpenArena must not name.`);
      for (const hex of bannedPaletteHits(line)) problems.push(`${file}:${i + 1}: uses palette value ${hex}, which OpenArena must not use.`);
      if (/\.(?:[cm]?[jt]sx?)$/.test(file) && PROGRAM_BRANCH.test(line) && !PROGRAM_BRANCH_ALLOWED.some((r) => r.test(file))) {
        problems.push(`${file}:${i + 1}: branches on a program name. Read the program profile instead.`);
      }
    });
  }
  return { count: files.length, problems };
}

function checkCommits(range) {
  const log = execFileSync('git', ['log', '--format=%H%n%B%n--end--', range], { encoding: 'utf8' });
  const problems = [];
  for (const block of log.split('--end--')) {
    const [sha, ...body] = block.trim().split('\n');
    if (!sha) continue;
    const text = body.join('\n');
    if (bannedNameHits(text).length || bannedPaletteHits(text).length) problems.push(`commit ${sha.slice(0, 12)}: the message names something OpenArena must not name.`);
  }
  return problems;
}

/** True for the addresses GitHub publishes in place of a person's own. */
export function isNoreplyAddress(email) {
  return /^[^@\s]+@users\.noreply\.github\.com$/i.test(email) || /^noreply@github\.com$/i.test(email);
}

function checkAuthors(range) {
  const log = execFileSync('git', ['log', '--format=%H %ae %ce', range], { encoding: 'utf8' });
  const problems = [];
  for (const line of log.split('\n').filter(Boolean)) {
    const [sha, author, committer] = line.split(' ');
    // The address itself is never printed, so the check's own output cannot leak it.
    if (!isNoreplyAddress(author ?? '') || !isNoreplyAddress(committer ?? '')) problems.push(`commit ${sha.slice(0, 12)}: the author or committer address is not a GitHub noreply address. Set user.email for this repository and remake the commit before pushing.`);
  }
  return problems;
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMain) {
  const { count, problems } = checkFiles();
  const i = process.argv.indexOf('--commits');
  if (i !== -1) problems.push(...checkCommits(process.argv[i + 1] ?? 'HEAD'));
  const a = process.argv.indexOf('--authors');
  if (a !== -1) problems.push(...checkAuthors(process.argv[a + 1] ?? 'HEAD'));
  if (problems.length) {
    console.error(problems.join('\n'));
    console.error(`Name check failed: ${problems.length} problem(s).`);
    process.exit(1);
  }
  console.log(`Name check passed: ${count} files${i !== -1 ? ' and commit messages' : ''}${a !== -1 ? ' and commit addresses' : ''}.`);
}
