// @ts-check
/**
 * Alliance selection and the playoff bracket for the venue screens: pure
 * view models of the public state's `playoffs`, then two small renderers.
 * Team numbers, team names, and alliance numbers only.
 */

import { h } from './dom.js';
import { teamName } from './model.js';

/**
 * @typedef {import('./model.js').PublicState} PublicState
 * @typedef {{ alliance: number, captain: string, picks: string[], backup: string | null, lineup: string[] }} PublicAlliance
 * @typedef {{ number: string, name: string }} TeamCell
 * @typedef {{ label: string, teams: string[], score: number | null, won: boolean }} BracketRow
 * @typedef {{ title: string, rows: BracketRow[], word: string }} BracketCard
 * @typedef {{ title: string, cards: BracketCard[] }} BracketColumnView
 */

/** Words for a bracket card's status. A decided card says nothing: its winner row says Won. */
const STATUS_WORDS = /** @type {Record<string, string>} */ ({ waiting: 'Waiting', scheduled: 'Up next', onField: 'On the field', decided: '', tied: 'Tied', notNeeded: 'Not needed' });
const COLUMN_TITLES = /** @type {Record<string, string>} */ ({ upper: 'Upper bracket', lower: 'Lower bracket', finals: 'Finals' });

export const WON = 'Won';
/** A decided card's word when a disqualification, not the score, decided it. */
export const BY_DQ = 'By disqualification';
/** The same when a tiebreaker decided it. @param {string} criterion */
export const onTiebreak = (criterion) => `On ${criterion}`;

/** The playoff panels a screen rotates through between matches. @param {PublicState} state @returns {Array<'alliances' | 'bracket'>} */
export function playoffPanels(state) {
  const p = state.playoffs;
  if (!p) return [];
  if (p.bracket) return ['bracket'];
  return p.selection?.status === 'open' || p.selection?.status === 'final' ? ['alliances'] : [];
}

/** "Alliance 3 is choosing" while selection is open, else "Alliances are set". @param {PublicState} state */
export function selectionHead(state) {
  const clock = state.playoffs?.selection?.onClock;
  return clock ? `Alliance ${clock.alliance} is choosing` : 'Alliances are set';
}

/** The last answer, in one sentence, or an empty string. @param {PublicState} state */
export function lastAnswerLine(state) {
  const last = state.playoffs?.selection?.last;
  if (!last || state.playoffs?.selection?.status !== 'open') return '';
  return `Team ${last.team} ${last.response === 'declined' ? 'declined' : 'accepted'} alliance ${last.alliance}.`;
}

/**
 * The alliances table: Captain, a column per pick, and Backup when any alliance has one.
 * @param {PublicState} state
 * @returns {{ columns: string[], rows: Array<{ alliance: number, cells: TeamCell[] }> }}
 */
export function allianceRows(state) {
  /** @type {PublicAlliance[]} */
  const alliances = state.playoffs?.selection?.alliances ?? [];
  const picks = Math.max(Number(state.playoffs?.selection?.picksPerAlliance) || 0, ...alliances.map((a) => a.picks.length));
  const backups = alliances.some((a) => a.backup);
  const columns = ['Captain', ...Array.from({ length: picks }, (_, i) => `Pick ${i + 1}`), ...(backups ? ['Backup'] : [])];
  /** @param {string} number */
  const cell = (number) => ({ number, name: number ? teamName(state, number) : '' });
  const rows = alliances.map((a) => ({
    alliance: a.alliance,
    cells: [cell(a.captain), ...Array.from({ length: picks }, (_, i) => cell(a.picks[i] ?? '')), ...(backups ? [cell(a.backup ?? '')] : [])],
  }));
  return { columns, rows };
}

/** The bracket in columns of cards, each side with its alliance and teams, or where it comes from. @param {PublicState} state @returns {BracketColumnView[]} */
export function bracketColumns(state) {
  const bracket = state.playoffs?.bracket;
  if (!bracket) return [];
  /** @type {PublicAlliance[]} */
  const alliances = state.playoffs?.selection?.alliances ?? [];
  /** @param {number} n */
  const lineup = (n) => alliances.find((a) => a.alliance === n)?.lineup ?? [];
  /** @type {string[]} */
  const columns = bracket.columns ?? [];
  return columns.map((col) => ({
    title: COLUMN_TITLES[col] ?? col,
    cards: (bracket.series ?? [])
      .filter((/** @type {any} */ s) => s.column === col)
      .map((/** @type {any} */ s) => ({
        title: s.title,
        word: s.decidedBy === 'disqualification' ? BY_DQ : s.decidedBy === 'tiebreak' ? onTiebreak(s.criterion ?? 'a tiebreaker') : (STATUS_WORDS[s.status] ?? ''),
        rows: /** @type {const} */ (['red', 'blue']).map((side) => {
          const n = s[side];
          return {
            label: n !== null && n !== undefined ? `Alliance ${n}` : side === 'red' ? s.redFrom : s.blueFrom,
            teams: n !== null && n !== undefined ? lineup(n) : [],
            score: s.scores ? s.scores[side] : null,
            won: n !== null && n !== undefined && s.winner === n,
          };
        }),
      })),
  }));
}

/** "Alliance 1 wins the playoffs." once the bracket is done, else an empty string. @param {PublicState} state */
export function championLine(state) {
  const champion = state.playoffs?.bracket?.champion;
  return typeof champion === 'number' ? `Alliance ${champion} wins the playoffs.` : '';
}
