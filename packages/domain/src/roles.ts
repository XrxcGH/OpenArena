/**
 * Roles and the admin code. One admin code opens every door, and the role a
 * device signs in as decides what it may do. A person sets the code at first
 * run. It travels only in POST bodies and is stored as a salted slow hash; its
 * value is never logged.
 */

export type Role = 'viewer' | 'desk' | 'talent' | 'scorer' | 'official' | 'fieldLead' | 'judgeAdvisor' | 'admin';

export const ROLES: readonly Role[] = ['viewer', 'desk', 'talent', 'scorer', 'official', 'fieldLead', 'judgeAdvisor', 'admin'];

/** Roles that sign in with the admin code. Viewer needs none. */
export const CODED_ROLES: readonly Exclude<Role, 'viewer'>[] = ['desk', 'talent', 'scorer', 'official', 'fieldLead', 'judgeAdvisor', 'admin'];

export const ROLE_LABELS: Record<Role, string> = {
  viewer: 'Viewer',
  desk: 'Desk',
  talent: 'Announcer',
  scorer: 'Scorer',
  official: 'Official',
  fieldLead: 'Field lead',
  judgeAdvisor: 'Judge Advisor',
  admin: 'Admin',
};

/** Roles held by adults only. */
export const ADULT_ONLY_ROLES: readonly Role[] = ['official', 'fieldLead'];

/** QR sign-in is never offered for these. */
export const NO_QR_SIGN_IN: readonly Role[] = ['admin', 'fieldLead'];

/** What the wizard fills in for the admin code. It is public, so robot control stays off while it is in use. */
export const DEFAULT_ADMIN_CODE = '2027';

export const MIN_CODE_LENGTH = 4;

/** Trivial codes refused at setup. The donor's published defaults are refused by the trivial-sequence rule too. */
const BLOCKED_CODES = new Set(['password', 'openarena', 'changeme', 'letmein', 'qwerty', 'qwertyui', 'admin123', 'abcdef', 'abcdefgh']);

/**
 * A code as OpenArena reads it, wherever it is set or typed: no spaces or
 * invisible characters at its ends, and wide digits read as plain ones. A
 * phone keyboard or a paste adds these, and a person cannot see them.
 */
export function cleanCode(code: string): string {
  return code.normalize('NFKC').replace(/^[\s\p{Cc}\p{Cf}]+|[\s\p{Cc}\p{Cf}]+$/gu, '');
}

/** Robot control asks for this many characters. */
const ROBOT_CODE_LENGTH = 8;

/** Words a stranger would try early, alone or with numbers. Longest first, so a word inside another never hides it. */
const EASY_WORDS = [
  '2027', 'admin', 'pass', 'password', 'passwort', 'code', 'pin', 'secret', 'test', 'team', 'teams', 'robot', 'robots', 'robotics', 'field', 'arena', 'openarena', 'event', 'match',
  'referee', 'ref', 'scorer', 'score', 'desk', 'judge', 'official', 'volunteer', 'crew', 'staff', 'coach', 'mentor', 'guest', 'root', 'user', 'demo', 'default', 'first', 'ftc', 'frc', 'login',
  'welcome', 'hello', 'changeme', 'letmein', 'iloveyou', 'monkey', 'dragon', 'sunshine', 'princess', 'football', 'baseball', 'superman', 'batman', 'master', 'shadow',
  'qwerty', 'qwertyui', 'qwertyuiop', 'qwer', 'asdf', 'asdfgh', 'asdfghjkl', 'zxcv', 'zxcvbn', 'zxcvbnm', '1q2w3e', '1q2w3e4r', '1q2w3e4r5t', 'q1w2e3r4', '1qaz2wsx', 'qazwsx', 'zaq12wsx', 'abc', 'abcd', 'xyz',
].sort((a, b) => b.length - a.length);

/** Each word also with the signs people put for its letters: p@ssw0rd. */
const LOOKALIKES: Record<string, string> = { a: '[a4@]', e: '[e3]', i: '[i1!]', o: '[o0]', s: '[s5$]' };
const EASY_WORD = new RegExp(EASY_WORDS.map((w) => w.replace(/[aeios]/g, (c) => LOOKALIKES[c]!)).join('|'), 'g');

/** True for one block over and over, the last one cut short perhaps: 12341234, 12312312. */
function isRepeated(code: string): boolean {
  for (let n = 1; n <= code.length / 2; n += 1) if (code.slice(n) === code.slice(0, -n)) return true;
  return false;
}

/** True when every character is the one before it or next to it: 11223344, 12344321. */
const isCounting = (code: string) => [...code].every((c, i) => i === 0 || Math.abs(c.charCodeAt(0) - code.charCodeAt(i - 1)) <= 1);

/**
 * True for a code a stranger would try early: a short one, a repeated or counted one, or common words with nothing
 * but digits and signs around them. It stays fine for an event; robot control asks for a better one.
 */
export function isEasyCode(code: string): boolean {
  const c = cleanCode(code).toLowerCase().replace(/[\s._-]+/g, '');
  if (c.length < ROBOT_CODE_LENGTH || codeProblems(c).length > 0 || c === '1234567890') return true;
  if (new Set(c).size <= 2 || isRepeated(c) || isCounting(c)) return true;
  const rest = c.replace(EASY_WORD, '');
  return rest !== c && !/\p{L}/u.test(rest);
}

/** Plain sentences for every reason an admin code is refused; empty when the code is acceptable. */
export function codeProblems(typed: string): string[] {
  const code = cleanCode(typed);
  const problems: string[] = [];
  if (code.length < MIN_CODE_LENGTH) problems.push(`The admin code needs at least ${MIN_CODE_LENGTH} characters.`);
  const lower = code.toLowerCase();
  if (BLOCKED_CODES.has(lower)) problems.push('That code is on the list of codes that are too easy to guess.');
  if (/^(.)\1+$/.test(code)) problems.push('A code cannot be one character repeated.');
  if (isSequence(lower)) problems.push('A code cannot be a straight run such as 123456 or abcdef.');
  return problems;
}

function isSequence(code: string): boolean {
  if (code.length < 4) return false;
  let up = true;
  let down = true;
  for (let i = 1; i < code.length; i += 1) {
    const d = code.charCodeAt(i) - code.charCodeAt(i - 1);
    if (d !== 1) up = false;
    if (d !== -1) down = false;
  }
  return up || down;
}

/**
 * Opaque actor references for the envelope's `by` field and payload roles.
 * Never a person's name.
 */
export const Actor = {
  role: (role: Role) => role,
  scorer: (stationId: string) => `scorer:${stationId}`,
  referee: (n: number) => `referee:${n}`,
  headReferee: () => 'headReferee',
  fieldLead: (fieldId: string) => `fieldLead:${fieldId}`,
  device: (id: string) => `device:${id}`,
  person: (localId: string) => `person:${localId}`,
} as const;
