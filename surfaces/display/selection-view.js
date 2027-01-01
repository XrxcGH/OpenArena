// @ts-check
/**
 * What the alliance selection screen says, worked out from the core's public
 * state and the core's time. Pure: no DOM, so tests run it in Node.
 */

/**
 * @typedef {{ mode: 'next' | 'ask' | 'break' | 'hold' | 'run' | 'pause' | 'stop' | 'off', leftMs: number, ofMs: number, at: string, autoMs?: number }} PickClock
 * @typedef {{
 *   phase: 'rollCall' | 'pick' | 'final', size: number, count: number, down: boolean[], round: number, now: number, none: boolean, left: number,
 *   alliances: string[][], wait: number[], moved: Record<number, 'UP' | 'NEW'>, heirs: string[],
 *   caps: Array<{ team: string, rank: number, st: string }>, list: Array<{ team: string, rank: number, st: '' | 'gone' | 'no' }>,
 *   clock: PickClock | null, invited: string | null, pickSec: number | null, warnSec: number, sound: boolean, backups: boolean,
 *   rollCall: { teams: Array<{ team: string, rank: number, st: string }>, missing: string[], paged: string[] } | null,
 * }} SelectionScreen
 * @typedef {'check' | 'clock' | 'dots' | 'dash' | 'down' | 'up' | 'rise' | 'plus'} Glyph
 * @typedef {{ team: string, rank: number, look: '' | 'cap' | 'stay' | 'no' | 'may' | 'iv' | 'page', next: boolean }} ListTeam
 * @typedef {{ look: '' | 'hold' | 'gold' | 'rest' | 'nock', top: string, check?: boolean, clock?: string, frac?: number, word?: string }} Plate
 * @typedef {{ kind: 'team', team: string, mark: '' | 'rise' | 'plus' } | { kind: 'invited', team: string } | { kind: 'next' | 'wait' | 'none' | 'open' } | { kind: 'picking', glyph: Glyph }} Cell
 * @typedef {{
 *   title: string, size: number, current: number, down: boolean[], done: boolean,
 *   rows: Array<{ alliance: number, look: '' | 'now' | 'soon', cells: Cell[] }>,
 *   plate: Plate, kind: 'list' | 'page' | 'backups' | 'picked', head: string, keys: Array<'next' | 'cap' | 'no'>, teams: ListTeam[], cols: number, lines: number,
 *   leftMs: number | null,
 * }} SelectionPage
 */

/** The selection screen, or null when the screens show something else. @param {import('../shared/model.js').PublicState} state @returns {SelectionScreen | null} */
export function selectionOf(state) {
  return /** @type {{ screen?: SelectionScreen | null } | null | undefined} */ (/** @type {unknown} */ (state.playoffs))?.screen ?? null;
}

/** "1:30". A clock shows 0:01 until it is really over, as at the desk. @param {number} ms */
const mmss = (ms) => {
  const s = Math.ceil(Math.max(0, ms) / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** Backup teams on the last page. */
const BACKUPS = 8;

/**
 * The clock at this moment, the same as the core counts it.
 * @param {PickClock} c
 * @param {number} nowMs
 */
function clockNow(c, nowMs) {
  const gone = Math.max(0, nowMs - Date.parse(c.at));
  if (c.mode === 'next' && c.autoMs !== undefined && gone >= c.autoMs) return { mode: 'run', leftMs: Math.max(0, c.leftMs - (gone - c.autoMs)) };
  return { mode: c.mode, leftMs: c.mode === 'run' || c.mode === 'break' ? Math.max(0, c.leftMs - gone) : c.leftMs };
}

/**
 * The plate over the list, and what stands in the empty place of the alliance whose turn it is.
 * @param {SelectionScreen} s
 * @param {number} nowMs
 * @returns {{ plate: Plate, quiet: boolean, glyph: Glyph, leftMs: number | null }}
 */
function moment(s, nowMs) {
  if (s.phase === 'final' || s.now === 0) return { plate: { look: 'nock', top: 'ALL PICKED', check: true }, quiet: false, glyph: 'dash', leftMs: null };
  const top = `ALLIANCE ${s.now}`;
  if (s.none) return { plate: { look: 'nock', top, word: 'NO TEAM LEFT' }, quiet: false, glyph: 'dash', leftMs: null };
  const c = s.clock;
  const at = c ? clockNow(c, nowMs) : null;
  const frac = c && at && c.ofMs > 0 ? Math.min(1, at.leftMs / c.ofMs) : 0;
  /** @param {string} word @param {Plate['look']} look @param {boolean} [quiet] */
  const timed = (word, look, quiet = false) => ({ plate: { look, top, clock: mmss(at?.leftMs ?? 0), word }, quiet, glyph: /** @type {const} */ ('clock'), leftMs: null });
  switch (at?.mode) {
    case 'break':
      if (at.leftMs > 0) return { plate: { look: 'rest', top: 'BREAK', clock: mmss(at.leftMs), frac }, quiet: true, glyph: 'clock', leftMs: null };
      // The break is over: the next alliance and the time it will have.
      return { plate: s.pickSec ? { look: 'hold', top, clock: mmss(s.pickSec * 1000), word: 'NEXT' } : { look: 'nock', top, word: 'NEXT' }, quiet: true, glyph: 'clock', leftMs: null };
    case 'hold':
      return { plate: { look: 'rest', top: 'BREAK', clock: mmss(at.leftMs), frac }, quiet: true, glyph: 'clock', leftMs: null };
    case 'next':
      return timed('NEXT', 'hold', true);
    case 'ask':
      return { plate: { look: 'nock', top, word: 'NEXT' }, quiet: true, glyph: 'dots', leftMs: null };
    case 'run':
      if (at.leftMs <= 0) return { ...timed('TIME IS UP', 'gold'), leftMs: 0 };
      return { plate: { look: '', top, clock: mmss(at.leftMs), frac }, quiet: false, glyph: 'clock', leftMs: at.leftMs };
    case 'pause':
      return timed('PAUSED', 'hold');
    case 'stop':
      return timed('CLOCK STOPPED', 'hold');
    default:
      return { plate: { look: 'nock', top, word: s.invited ? 'INVITES' : 'PICKING' }, quiet: false, glyph: 'dots', leftMs: null };
  }
}

/** The plate during roll call. @param {SelectionScreen} s @param {number} nowMs @returns {Plate} */
function rollCallPlate(s, nowMs) {
  const at = s.clock ? clockNow(s.clock, nowMs) : null;
  if (!s.clock || !at || at.leftMs <= 0) return { look: 'nock', top: 'ROLL CALL', word: at ? 'STARTS SOON' : '' };
  return { look: 'rest', top: 'STARTS IN', clock: mmss(at.leftMs), frac: s.clock.ofMs > 0 ? Math.min(1, at.leftMs / s.clock.ofMs) : 0 };
}

/**
 * Everything the page draws.
 * @param {SelectionScreen} s
 * @param {number} nowMs core time
 * @returns {SelectionPage}
 */
export function selectionPage(s, nowMs) {
  const before = s.phase === 'rollCall';
  const done = s.phase === 'final' || (!before && s.now === 0);
  const m = before ? { plate: rollCallPlate(s, nowMs), quiet: false, glyph: /** @type {Glyph} */ ('dash'), leftMs: null } : moment(s, nowMs);
  const current = done ? 0 : s.round;

  const rows = s.alliances.map((teams, i) => {
    const alliance = i + 1;
    const turn = !before && !done && alliance === s.now;
    const cells = Array.from({ length: s.size }, (_, k) => {
      const team = teams[k];
      if (team) return /** @type {Cell} */ ({ kind: 'team', team, mark: k > 0 || done || before ? '' : s.moved[alliance] === 'NEW' ? 'plus' : s.moved[alliance] ? 'rise' : '' });
      if (done) return /** @type {Cell} */ ({ kind: 'none' });
      if (k !== current || before) return /** @type {Cell} */ ({ kind: 'open' });
      if (!turn) return /** @type {Cell} */ ({ kind: s.wait.includes(alliance) ? 'wait' : 'open' });
      if (s.invited) return /** @type {Cell} */ ({ kind: 'invited', team: s.invited });
      return /** @type {Cell} */ (m.quiet ? { kind: 'next' } : { kind: 'picking', glyph: m.glyph });
    });
    return { alliance, look: /** @type {'' | 'now' | 'soon'} */ (turn ? (m.quiet ? 'soon' : 'now') : ''), cells };
  });

  const page = { title: done ? 'THE ALLIANCES' : 'ALLIANCE SELECTION', size: s.size, current, down: s.down, done, rows, plate: m.plate, leftMs: m.leftMs };
  /** @param {SelectionPage['kind']} kind @param {string} head @param {ListTeam[]} teams @param {SelectionPage['keys']} [keys] @returns {SelectionPage} */
  const withList = (kind, head, teams, keys = []) => {
    const cols = kind === 'backups' || (kind === 'page' && teams.length <= BACKUPS) ? 2 : teams.length <= 26 ? 3 : s.size > 2 ? 4 : 5;
    return { ...page, kind, head, keys, teams, cols, lines: kind === 'backups' ? BACKUPS / 2 : Math.max(kind === 'page' ? 2 : 4, Math.ceil(teams.length / cols)) };
  };

  const paged = s.rollCall?.teams.filter((t) => s.rollCall?.paged.includes(t.team)) ?? [];
  if (before && paged.length) return withList('page', 'COME TO THE FIELD', paged.map((t) => ({ team: t.team, rank: t.rank, look: 'page', next: false })));
  if (done) {
    // A team that said no cannot come in as a backup.
    const spare = s.backups ? s.list.filter((t) => t.st === '').slice(0, BACKUPS) : [];
    return spare.length ? withList('backups', 'BACKUP TEAMS', spare.map((t) => ({ team: t.team, rank: t.rank, look: '', next: false }))) : withList('picked', '', []);
  }

  // A captain below can still be picked, so it stands in the list. A team that said no can still become a captain, so it is not struck then.
  const caps = before ? [] : s.caps.filter((c) => c.st === '' || c.st === 'captain');
  const heir = caps.some((c) => c.st === '') ? (s.heirs.find((t) => t !== s.invited) ?? null) : null;
  /** @type {ListTeam[]} */
  const teams = [
    ...caps.map((c) => ({ team: c.team, rank: c.rank, look: /** @type {ListTeam['look']} */ (c.team === s.invited ? 'iv' : c.st ? 'stay' : 'cap'), next: false })),
    ...s.list.filter((t) => t.st !== 'gone').map((t) => ({ team: t.team, rank: t.rank, look: /** @type {ListTeam['look']} */ (t.team === s.invited ? 'iv' : t.st === 'no' ? (heir ? 'may' : 'no') : ''), next: t.team === heir })),
  ].sort((a, b) => a.rank - b.rank);
  /** @type {SelectionPage['keys']} */
  const keys = [];
  if (heir) keys.push('next');
  if (teams.some((t) => t.look === 'cap')) keys.push('cap');
  if (teams.some((t) => t.look === 'no')) keys.push('no');
  const n = before ? teams.length : s.left;
  return withList('list', before ? `${n} OTHER ${n === 1 ? 'TEAM' : 'TEAMS'}` : keys.length > 2 ? `${n} LEFT` : `${n} ${n === 1 ? 'TEAM' : 'TEAMS'} LEFT`, teams, keys);
}

/**
 * The sound that is due between two frames: a short one when little time is left, and one when the time is up.
 * Nothing after a jump, so a page that was asleep does not sound late, and nothing under an emergency banner.
 * @param {number | null} was
 * @param {number | null} is
 * @param {number} warnSec
 * @param {boolean} [emergency]
 * @returns {'cue' | 'end' | null}
 */
export function clockSound(was, is, warnSec, emergency = false) {
  if (emergency || was === null || is === null || is >= was || was - is >= 2000) return null;
  if (was > 0 && is <= 0) return 'end';
  return was > warnSec * 1000 && is <= warnSec * 1000 ? 'cue' : null;
}
