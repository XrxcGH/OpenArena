/**
 * Roles and codes. OpenArena ships with no codes: every code is set at
 * first run. Codes travel only in POST bodies and are stored as salted slow
 * hashes; no code value is ever logged.
 */

export type Role = 'viewer' | 'desk' | 'talent' | 'scorer' | 'official' | 'fieldLead' | 'judgeAdvisor' | 'admin';

export const ROLES: readonly Role[] = ['viewer', 'desk', 'talent', 'scorer', 'official', 'fieldLead', 'judgeAdvisor', 'admin'];

/** Roles that need a code. Viewer needs none. */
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

export function minimumCodeLength(role: Role): number {
  return role === 'admin' ? 8 : 6;
}

/** Trivial codes refused at setup. The donor's published defaults are refused by the trivial-sequence rule too. */
const BLOCKED_CODES = new Set(['password', 'openarena', 'changeme', 'letmein', 'qwerty', 'qwertyui', 'admin123', 'abcdef', 'abcdefgh']);

/** Plain sentences for every reason a code is refused; empty when the code is acceptable. */
export function codeProblems(role: Role, code: string): string[] {
  const problems: string[] = [];
  const min = minimumCodeLength(role);
  if (code.length < min) problems.push(`The ${ROLE_LABELS[role]} code needs at least ${min} characters.`);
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
