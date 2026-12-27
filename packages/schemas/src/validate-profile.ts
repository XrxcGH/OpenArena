import { PROGRAM_ID_PATTERN } from '@openarena/event-log';
import { arr, bool, isObject, num, str, type Add, type SchemaProblem } from './check.js';
import { MATCH_LEVELS, type ProgramProfile } from './profile.js';

export function validateProfile(value: unknown): SchemaProblem[] {
  const problems: SchemaProblem[] = [];
  const add: Add = (path, message) => problems.push({ path, message });
  if (!isObject(value)) return [{ path: '', message: 'A program profile must be a JSON object.' }];
  const p = value;
  if (typeof p.programId !== 'string' || !PROGRAM_ID_PATTERN.test(p.programId)) {
    add('programId', 'programId must be a lowercase id such as ftc.');
  }
  str(add, p, 'displayName', '');
  str(add, p, 'matchKeyFormat', '');
  const shape = p.shape;
  if (!isObject(shape)) add('shape', 'shape must say alliance or tables.');
  else if (shape.kind === 'alliance') {
    const sides = arr(add, shape, 'sides', 'shape.');
    if (sides.length < 2) add('shape.sides', 'Alliance play needs at least two sides.');
    const ids = new Set<string>();
    sides.forEach((s, i) => {
      if (!isObject(s) || typeof s.id !== 'string' || typeof s.label !== 'string') add(`shape.sides[${i}]`, 'Each side needs an id and a label.');
      else if (ids.has(s.id)) add(`shape.sides[${i}].id`, `Side id "${s.id}" is used twice.`);
      else ids.add(s.id);
    });
    if (ids.has('none')) add('shape.sides', '"none" is reserved and cannot be a side id.');
    num(add, shape, 'teamsPerSide', 'shape.', 1);
    bool(add, shape, 'playoffBackup', 'shape.');
  } else if (shape.kind === 'tables') {
    str(add, shape, 'tableLabel', 'shape.');
    if (shape.teamsPerTable !== 1) add('shape.teamsPerTable', 'Table play has one team per table.');
  } else add('shape.kind', 'shape.kind must be alliance or tables.');
  const levels = arr(add, p, 'matchLevels', '');
  levels.forEach((l, i) => {
    if (!MATCH_LEVELS.includes(l as never)) add(`matchLevels[${i}]`, `"${String(l)}" is not a match level.`);
  });
  if (!isObject(p.teamNumber)) add('teamNumber', 'teamNumber needs a pattern and a rule.');
  else {
    str(add, p.teamNumber, 'pattern', 'teamNumber.');
    str(add, p.teamNumber, 'rule', 'teamNumber.');
    if (typeof p.teamNumber.pattern === 'string') {
      try {
        new RegExp(p.teamNumber.pattern);
      } catch {
        add('teamNumber.pattern', 'teamNumber.pattern is not a valid regular expression.');
      }
    }
  }
  if (!isObject(p.fixtureTeamRange)) add('fixtureTeamRange', 'fixtureTeamRange needs min and max.');
  else {
    num(add, p.fixtureTeamRange, 'min', 'fixtureTeamRange.', 1);
    num(add, p.fixtureTeamRange, 'max', 'fixtureTeamRange.', 1);
  }
  arr(add, p, 'fieldSystems', '');
  num(add, p, 'queueLeadMatches', '', 0);
  if (p.cardOn !== undefined && p.cardOn !== 'number') add('cardOn', 'cardOn must be number when present.');
  if (!isObject(p.robotControl) || typeof p.robotControl.allowed !== 'boolean' || !Array.isArray(p.robotControl.links)) {
    add('robotControl', 'robotControl needs allowed (true or false) and a links list.');
  } else if (p.robotControl.notOffered !== undefined) {
    const n = p.robotControl.notOffered;
    if (p.robotControl.allowed === true) add('robotControl.notOffered', 'A program that allows robot control has no not-offered text.');
    if (!isObject(n)) add('robotControl.notOffered', 'notOffered needs a title and a body.');
    else {
      str(add, n, 'title', 'robotControl.notOffered.');
      if (!Array.isArray(n.body) || n.body.length === 0 || n.body.some((line) => typeof line !== 'string' || line.length === 0)) {
        add('robotControl.notOffered.body', 'body must be a list of one or more sentences.');
      }
    }
  }
  arr(add, p, 'ruleNotes', '');
  if (p.defaultPackId !== undefined && (typeof p.defaultPackId !== 'string' || p.defaultPackId.length === 0)) {
    add('defaultPackId', 'defaultPackId must be a pack id when present.');
  }
  if (problems.length === 0) {
    const profile = p as unknown as ProgramProfile;
    for (const n of [profile.fixtureTeamRange.min, profile.fixtureTeamRange.max]) {
      if (!checkTeamNumber(profile, String(n)).ok) add('fixtureTeamRange', `Fixture team ${n} fails this program's own team-number rule.`);
    }
  }
  return problems;
}

export function checkTeamNumber(profile: ProgramProfile, team: string): { ok: boolean; reason?: string } {
  if (!new RegExp(`^(?:${profile.teamNumber.pattern})$`).test(team)) return { ok: false, reason: profile.teamNumber.rule };
  const numeric = Number.parseInt(team, 10);
  if (profile.teamNumber.max !== undefined && Number.isFinite(numeric) && numeric > profile.teamNumber.max) {
    return { ok: false, reason: profile.teamNumber.rule };
  }
  return { ok: true };
}
