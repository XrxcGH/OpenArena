// @ts-check
/**
 * Words for the head referee panel: match states, the match picker, the
 * score tiles, the band that says what blocks the commit, the differences,
 * the fouls grid, the stations table, the disqualify guard, and the commit
 * sheet. No DOM here; tests run it in Node.
 */

import { breakdownView, sideLabel, stationLabel } from '../shared/model.js';
import { PANEL_SAYS, dqOutcomeLine, fill, winsWord, wonHow } from '../shared/says.js';

/** A catalog line by id. @param {keyof typeof PANEL_SAYS} id @returns {{ what: string, todo: string }} */
const say = (id) => PANEL_SAYS[id];

/** Match states in words, never the raw ids. @type {Record<string, string>} */
export const STATE_WORDS = {
  scheduled: 'Scheduled',
  loaded: 'On the field',
  running: 'Running',
  scoring: 'Scoring',
  underReview: 'Under review',
  committed: 'Committed',
  posted: 'Posted',
  aborted: 'Stopped',
  replayPending: 'Replay next',
};

/** @param {string} state */
export function stateWord(state) {
  return STATE_WORDS[state] ?? state;
}

/**
 * One option in the match picker: "Qualification 14, under review". It
 * names the match from the review API's title, then from the public record,
 * and never shows the raw match key.
 * @param {{ matchKey: string, state: string, title?: string | null }} candidate
 * @param {string | null} [recordTitle] the title from the public state, when the API sent none
 */
export function pickerLabel(candidate, recordTitle = null) {
  const title = candidate.title || recordTitle || 'Match';
  return `${title}, ${stateWord(candidate.state).toLowerCase()}`;
}

/**
 * A disqualify button's words. A disqualified team carries the stop glyph.
 * @param {string} team
 * @param {boolean} on
 */
export function dqLabel(team, on) {
  return on ? `\u2715 ${team} disqualified` : `Disqualify ${team}`;
}

/** What the disqualify guard says at each step: open, pick a team, then ask again. */
export const DQ_WORDS = {
  open: 'Disqualify a team',
  hint: 'Asks which team, then asks again. That team gets 0 points and 0 ranking points for this match.',
  pick: 'Which team?',
  back: 'Go back',
  undo: 'Undo',
  /** @param {string} team */
  ask: (team) => `Disqualify ${team}?`,
  sure: 'That team gets 0 points and 0 ranking points for this match. It takes effect when you commit.',
  /** @param {string} team */
  yes: (team) => `Disqualify ${team}`,
};

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

/** "four" for 4; digits past ten. @param {number} n */
export function numberWord(n) {
  return NUMBER_WORDS[n] ?? String(n);
}

/** "Red 1", "Red 1 and Red 2", "Red 1, Red 2, and Blue 1". @param {string[]} items */
export function andList(items) {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

/** @param {string} s */
const upFirst = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The line over each score tile: "Red · leads by 23" on the leader, the
 * side alone on the rest, "tied" on both when level. After commit the
 * leader "wins by", or the side a disqualification gave a playoff match to
 * "wins by disqualification". A tiebreaker reads "wins on major foul points".
 * @param {Record<string, number>} totals score by side id, in side order
 * @param {(id: string) => string} side a side's word
 * @param {boolean} [committed]
 * @param {{ winner: string | null, tie: boolean, reason?: string, criterion?: string } | null} [outcome] the committed result's outcome, when a disqualification or a tiebreaker decided it
 * @returns {Record<string, string>}
 */
export function leadWords(totals, side, committed = false, outcome = null) {
  const entries = Object.entries(totals);
  const sorted = [...entries].sort((a, b) => b[1] - a[1]);
  const [first, second] = sorted;
  /** @type {Record<string, string>} */
  const out = {};
  for (const [id] of entries) out[id] = outcome?.tie ? `${side(id)} \u00b7 tied` : outcome?.winner === id ? `${side(id)} \u00b7 wins ${wonHow(outcome)}` : side(id);
  if (outcome) return out;
  if (!first || !second) return out;
  if (first[1] === second[1]) {
    for (const [id, n] of entries) if (n === first[1]) out[id] = `${side(id)} \u00b7 tied`;
    return out;
  }
  out[first[0]] = `${side(first[0])} \u00b7 ${committed ? 'wins' : 'leads'} by ${first[1] - second[1]}`;
  return out;
}

/**
 * The commit sheet's lines: the match, the scores and who wins, any
 * disqualified team, and what a commit means.
 * @param {string} title the match name, such as "Qualification 14"
 * @param {Record<string, number | unknown>} totals score by side id
 * @param {(id: string) => string} side a side's word
 * @param {string[]} dq disqualified team numbers
 * @param {string[]} [losing] the sides a disqualification makes lose, in a playoff match where the core says it does
 * @param {Array<{ team: string, counts: string }>} [noShows] the teams that did not come, and how each counts
 * @param {{ winner: string, criterion: string } | null} [tiebreak] what decides a tied playoff match
 * @param {boolean} [practice] a practice match, which is never the record
 */
export function commitSummary(title, totals, side, dq, losing = [], noShows = [], tiebreak = null, practice = false) {
  const entries = Object.entries(totals).map(([id, n]) => /** @type {[string, number]} */ ([id, Number(n)]));
  const scores = entries.map(([id, n]) => `${side(id)} ${n}`).join(' \u00b7 ');
  const sorted = [...entries].sort((a, b) => b[1] - a[1]);
  const [first, second] = sorted;
  let outcome = '';
  if (first && second) outcome = first[1] === second[1] ? ' Tied.' : ` ${side(first[0])} wins by ${first[1] - second[1]}.`;
  // A side that had already lost on points still loses on points.
  if (losing.length > 1) outcome = first && second && first[1] === second[1] ? ' Tied.' : ` ${dqOutcomeLine(null)}.`;
  else if (first && second && losing.length === 1 && (losing[0] === first[0] || first[1] === second[1])) {
    const winner = losing[0] === first[0] ? second[0] : first[0];
    outcome = ` ${dqOutcomeLine(side(winner))}.`;
  } else if (losing.length === 0 && tiebreak) outcome = ` Tied. ${winsWord(side(tiebreak.winner))} ${wonHow({ reason: 'tiebreak', criterion: tiebreak.criterion })}.`;
  const zero = noShows.filter((n) => n.counts === 'zero').map((n) => n.team);
  const uncounted = noShows.filter((n) => n.counts !== 'zero').map((n) => n.team);
  // A no-show saved as disqualified has its own line.
  const marked = dq.filter((t) => !zero.includes(t));
  /** @param {'review.noShowZero' | 'review.noShowOut'} id @param {string[]} teams */
  const noShowLine = (id, teams) => fill(`${say(id).what} ${say(id).todo}`, { teams: teams.join(', '), them: teams.length === 1 ? 'that team' : 'those teams' });
  return {
    title: `Commit ${title}?`,
    scores: `${scores}.${outcome}`,
    dq: marked.length ? `Disqualified: ${marked.join(', ')}. ${marked.length === 1 ? 'That team gets' : 'Those teams get'} 0 points and 0 ranking points for this match.` : zero.length ? 'No other team disqualified.' : 'No team disqualified.',
    noShows: [...(zero.length ? [noShowLine('review.noShowZero', zero)] : []), ...(uncounted.length ? [noShowLine('review.noShowOut', uncounted)] : [])],
    note: practice ? say('review.commitPractice').what : `${say('review.commitNote').what} ${say('review.commitNote').todo}`,
    back: 'Go back',
    yes: 'Yes, commit it',
  };
}

/**
 * The send-back sheet: what the head referee asks the scorers to check. The
 * reason shows on every scorer tablet; it may be left empty.
 * @param {string} title the match name, such as "Qualification 14"
 */
export function returnWords(title) {
  return {
    title: `Send ${title} back to the scorers?`,
    label: 'What should the scorers check?',
    placeholder: 'For example: count Red AUTO again',
    note: 'Every scorer tablet unlocks and shows this. Each station checks its values and sends final again.',
    back: 'Go back',
    yes: 'Yes, send it back',
    done: 'Sent back to the scorers.',
  };
}

/** Shown when the scores move while the commit sheet is open. */
export const SCORES_CHANGED = 'The scores changed. Check them and commit again.';

/** Shown when a disqualification changes on another screen while the commit sheet is open. */
export const DQ_CHANGED = 'The disqualified teams changed. Check them and commit again.';

/** Shown once a commit lands; the desk toast says the same. */
export const COMMITTED = say('review.committed').what;

/** The same for a practice match, which is never the record. */
export const COMMITTED_PRACTICE = say('review.committedPractice').what;

/**
 * @typedef {{ tone: 'go' | 'warn' | 'info', icon: 'check' | 'bang' | 'clock', what: string, todo: string }} Band
 * @typedef {{
 *   committed: boolean,
 *   missing: string[],
 *   unsettled: Array<{ stations: string[] }>,
 *   settled: number,
 *   lostUnset: Array<{ station: string, count: number }>,
 *   blockers: string[],
 *   counts: { sentFinal: number, stations: number },
 *   notFinal: string[],
 *   lost?: Array<{ station: string, part: boolean }>,
 *   foulsOpen?: boolean,
 *   notEntered?: number,
 *   practice?: boolean,
 *   unfinished?: boolean,
 * }} BandInput
 */

/**
 * The band under the score tiles: one bold line on what stands between the
 * panel and the commit, and one line on what to do. Station names are
 * already in words ("Red 1"), never ids. `lost` names the stations marked
 * lost that did not send final; `part` when what they sent will stand.
 * @param {BandInput} i
 * @returns {Band}
 */
export function reviewBand(i) {
  if (i.unfinished) return { tone: 'warn', icon: 'bang', ...say(i.committed ? 'review.unfinishedRest' : 'review.unfinished') };
  if (i.committed) return { tone: 'go', icon: 'check', ...say(i.practice ? 'review.committedPractice' : 'review.committed') };
  if (i.missing.length > 0) {
    const line = say('review.waitingSync');
    // Every station still out is named at once, whether it sent nothing yet or only not its final.
    return { tone: 'warn', icon: 'bang', what: fill(line.what, { stations: andList([...i.missing, ...(i.practice ? [] : i.notFinal)]) }), todo: line.todo };
  }
  // A station counts as done only on its newest final entry. Practice commits what was sent.
  if (!i.practice && i.notFinal.length > 0) {
    const line = say('review.waitingFinal');
    return { tone: 'warn', icon: 'bang', what: fill(line.what, { stations: andList(i.notFinal) }), todo: line.todo };
  }
  const n = i.unsettled.length;
  if (n > 0) {
    const others = i.lostUnset.length > 0 || i.blockers.length > n;
    /** @param {string} todo */
    const agrees = (todo) => (others ? todo : `${todo} ${say('review.elseAgrees').what}`);
    if (n === 1) {
      const between = i.unsettled[0]?.stations ?? [];
      const line = say(between.length > 1 ? 'review.diffOne' : 'review.diffOneStations');
      return { tone: 'warn', icon: 'bang', what: fill(line.what, { stations: andList(between) }), todo: agrees(line.todo) };
    }
    const line = say('review.diffMany');
    return { tone: 'warn', icon: 'bang', what: fill(line.what, { count: upFirst(numberWord(n)) }), todo: agrees(line.todo) };
  }
  const lost = i.lostUnset[0];
  if (lost) {
    const line = say('review.lost');
    return { tone: 'warn', icon: 'bang', what: fill(line.what, { station: lost.station, count: lost.count, values: lost.count === 1 ? 'values is' : 'values are' }), todo: line.todo };
  }
  if (i.blockers.length > 0) return { tone: 'warn', icon: 'bang', what: i.blockers[0] ?? '', todo: '' };
  const settledLine = i.settled === 1 ? say('review.settledOne').what : i.settled === 2 ? say('review.settledBoth').what : i.settled > 2 ? fill(say('review.settledAll').what, { count: numberWord(i.settled) }) : '';
  if (i.notFinal.length > 0 && i.counts.stations > 0) {
    const line = say('review.sentCount');
    return {
      tone: 'info',
      icon: 'clock',
      what: fill(line.what, { sent: i.counts.sentFinal, stations: i.counts.stations }),
      todo: fill(line.todo, { names: andList(i.notFinal), have: i.notFinal.length === 1 ? 'has' : 'have' }),
    };
  }
  // What is still open for a person, though nothing stops the commit: never "ready" beside it.
  const open = i.practice ? [] : [i.foulsOpen ? say('review.foulsOpen').what : '', i.notEntered ? fill(say('review.notEntered').what, { values: i.notEntered === 1 ? '1 value was' : `${i.notEntered} values were` }) : ''].filter(Boolean);
  const ready = open.length ? open.join(' ') : say('review.ready').what;
  // "All" counts finals that were sent, never a station marked lost.
  if (i.counts.sentFinal < i.counts.stations) {
    const lost = i.lost ?? [];
    const part = lost.filter((l) => l.part).map((l) => l.station);
    const todo = [
      lost.length ? fill(say('review.lostNamed').what, { stations: andList(lost.map((l) => l.station)), was: lost.length === 1 ? 'was' : 'were' }) : '',
      part.length ? fill(say('review.lostPart').what, { stations: andList(part) }) : '',
      settledLine,
    ];
    return { tone: lost.length ? 'warn' : 'info', icon: lost.length ? 'bang' : 'clock', what: `${fill(say('review.sentCount').what, { sent: i.counts.sentFinal, stations: i.counts.stations })} ${ready}`, todo: todo.filter(Boolean).join(' ') };
  }
  const all = i.counts.stations === 1 ? say('review.oneSent').what : i.counts.stations === 2 ? say('review.bothSent').what : i.counts.stations > 2 ? fill(say('review.allSent').what, { count: numberWord(i.counts.stations) }) : '';
  return { tone: open.length ? 'warn' : 'go', icon: open.length ? 'bang' : 'check', what: `${all ? `${all} ` : ''}${ready}`, todo: settledLine };
}

/**
 * The commit button's words, and whether it may be tapped. The words say
 * what is in the way, so a disabled button is never a dead end.
 * @param {{ unsettled: number, missing: string[], notFinal?: string[], lostUnset: number, blockers: number, pending: number }} i
 * @returns {{ label: string, ready: boolean }}
 */
export function commitAction(i) {
  // The same stations as the band: those that have not sent, then those that have not sent final.
  const waiting = [...i.missing, ...(i.notFinal ?? [])];
  if (waiting.length === 1) return { label: `Waiting for ${waiting[0]} to send final`, ready: false };
  if (waiting.length > 1) return { label: `Waiting for ${waiting.length} stations to send final`, ready: false };
  if (i.unsettled > 0) return { label: `Settle ${i.unsettled} ${i.unsettled === 1 ? 'difference' : 'differences'} to commit`, ready: false };
  if (i.lostUnset > 0) return { label: 'Set the lost values to commit', ready: false };
  if (i.pending > 0) return { label: 'Save your changes to commit', ready: false };
  return { label: 'Commit score', ready: i.blockers === 0 };
}

/**
 * @typedef {{ id: string, label: string, scope?: string, kind?: string, period?: string, entry?: string, points?: number, credit?: { to: string }, choices?: string[], instances?: number }} FieldInfo
 * @typedef {{ id: string, label: string, scoreLabel?: string }} PeriodInfo
 * @typedef {{ kind: 'side' | 'robot' | 'field', side: string | null, station: string | null, field: string, instance: number | null }} PathParts
 */

/**
 * A flat path in parts: `s.red.autoGears`, `r.red.red1.park`, `f.planterGears.0`.
 * @param {string} path
 * @returns {PathParts | null}
 */
export function parsePath(path) {
  const p = path.split('.');
  if (p[0] === 's' && p.length === 3) return { kind: 'side', side: p[1] ?? null, station: null, field: p[2] ?? '', instance: null };
  if (p[0] === 'r' && p.length === 4) return { kind: 'robot', side: p[1] ?? null, station: p[2] ?? null, field: p[3] ?? '', instance: null };
  if (p[0] === 'f' && p.length === 3) return { kind: 'field', side: null, station: null, field: p[1] ?? '', instance: Number(p[2]) };
  return null;
}

/**
 * What a value is, in the words the head referee reads: the team whose robot
 * it is, the field, its period, and the slot or side, such as "99901",
 * "Parked at the end", "TELEOP", "Red 1".
 * @param {string} path
 * @param {{ fields: FieldInfo[], periods: PeriodInfo[], labels: import('../shared/model.js').SideLabel[], fallback?: string, team?: string | null }} ctx
 * @returns {{ team: string, label: string, period: string, owner: string }}
 */
export function pathWords(path, ctx) {
  const parts = parsePath(path);
  const field = parts ? ctx.fields.find((f) => f.id === parts.field) : undefined;
  if (!parts || !field) return { team: '', label: ctx.fallback ?? 'A value', period: '', owner: '' };
  const label = parts.kind === 'field' && (field.instances ?? 1) > 1 ? `${field.label} ${(parts.instance ?? 0) + 1}` : field.label;
  const at = field.period && field.period !== 'any' ? ctx.periods.find((p) => p.id === field.period) : undefined;
  const period = at?.scoreLabel ?? at?.label ?? '';
  const owner = parts.kind === 'robot' && parts.station ? stationLabel(parts.station, ctx.labels) : parts.side ? sideLabel(parts.side, ctx.labels) : '';
  return { team: ctx.team ?? '', label, period, owner };
}

/** The words joined with a middle dot, the team number first, skipping the empty ones and a period its label names. @param {{ team?: string, label: string, period: string, owner: string }} w */
export function whatLine(w) {
  const named = ` ${w.label} `.toLowerCase().includes(` ${w.period} `.toLowerCase());
  return [w.team, w.label, named ? '' : w.period, w.owner].filter(Boolean).join(' \u00b7 ');
}

/**
 * A choice's buttons from the pack's choices: a side id reads as the side,
 * `none` reads None. No option is added, so None shows once.
 * @param {string[]} choices
 * @param {import('../shared/model.js').SideLabel[]} labels
 */
export function choiceOptions(choices, labels) {
  return choices.map((c) => ({ value: c, label: c === 'none' ? 'None' : sideLabel(c, labels) }));
}

/**
 * A value in words: Yes or No, a choice's word, or the number.
 * @param {unknown} value
 * @param {string | undefined} kind
 * @param {import('../shared/model.js').SideLabel[]} labels
 */
export function valueWord(value, kind, labels) {
  if (value === null || value === undefined) return 'Not set';
  if (kind === 'boolean' || typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (kind === 'choice' && typeof value === 'string') return value === 'none' ? 'None' : sideLabel(value, labels);
  return String(value);
}

/**
 * The settled receipt: "Gears planted, high, Red: settled at 8 by the head referee at 10:41:52."
 * @param {{ team?: string, label: string, owner: string }} w
 * @param {string} value the value in words
 * @param {string} at the time in words, or empty
 */
export function settledLine(w, value, at) {
  return `${[w.team, w.label, w.owner].filter(Boolean).join(', ')}: settled at ${value} by the head referee${at ? ` at ${at}` : ''}.`;
}

/** Keeps a logged reason inside the core's 200 characters. @param {string} text */
const fit = (text) => (text.length > 200 ? `${text.slice(0, 199)}.` : text);

/**
 * The reason logged when the head referee settles a difference by tapping a value.
 * @param {string} what the value's words
 * @param {Array<{ who: string, value: string }>} said each station and what it sent
 * @param {string} chosen
 */
export function settleReason(what, said, chosen) {
  return fit(`Settled a difference on ${what}: ${said.map((s) => `${s.who} said ${s.value}`).join(', ')}. Set to ${chosen}.`);
}

/** Who set or sent what: "Head referee 4, Red scorer 6". @param {string} value the head referee's, in words @param {Array<{ who: string, value: string }>} said what each station sent */
export function setLine(value, said) {
  return [`Head referee ${value}`, ...(said.length ? said.map((s) => `${s.who} ${s.value}`) : ['no scorer sent one'])].join(', ');
}

/** A lost station whose values the head referee scored as zero, in one line. @param {string} station @param {number} count */
export function zeroLine(station, count) {
  return `${station}: ${count} values scored as zero`;
}

/** The reason logged when those zeros are dropped. @param {string} station */
export function dropZeroReason(station) {
  return fit(`Dropped the zeros for ${station}, which was marked lost.`);
}

/** The reason logged when a head referee value is dropped. @param {string} what @param {string} value */
export function dropReason(what, value) {
  return fit(`Dropped the head referee's value on ${what}, which was ${value}.`);
}

/**
 * What each station had sent, and the head referee had set, for some values on the review this panel shows. It goes with a value the head referee
 * sets, so the core can refuse one that would override a scorer's value the panel has not shown yet.
 * @param {string[]} paths
 * @param {Record<string, { flat?: Record<string, unknown> }>} entries
 * @returns {Record<string, Record<string, unknown>>}
 */
export function sawValues(paths, entries) {
  return Object.fromEntries(paths.map((p) => [p, Object.fromEntries(Object.entries(entries).flatMap(([id, e]) => (e.flat && p in e.flat ? [[id, e.flat[p]]] : [])))]));
}

/** The reason logged when the head referee changes a foul count. @param {string} label @param {number} by */
export function foulReason(label, by) {
  return fit(`${label}: ${Math.abs(by)} ${by > 0 ? 'added' : 'taken off'} on the head referee panel.`);
}

/**
 * The head referee's own values (fouls) as a grid. With two sides, each
 * column holds the fouls one side committed, so the left column reads "Minor
 * fouls committed by Red" over "Blue gets 5 points each". Paths come from
 * the review view; points and credit from the public season.
 * @param {Record<string, { label: string, kind: string, side: string | null, entry: string, min?: number | null, max?: number | null }>} paths
 * @param {FieldInfo[]} fields
 * @param {string[]} sideIds
 * @param {import('../shared/model.js').SideLabel[]} labels
 * @returns {Array<{ path: string, side: string | null, label: string, hint: string, kind: string, min: number, max: number | null }>}
 */
export function refCells(paths, fields, sideIds, labels) {
  /** @type {Map<string, Array<{ path: string, info: { label: string, kind: string, min?: number | null, max?: number | null }, parts: PathParts | null }>>} */
  const byField = new Map();
  for (const [path, info] of Object.entries(paths)) {
    if (info.entry !== 'headReferee') continue;
    const parts = parsePath(path);
    const key = parts?.field ?? path;
    byField.set(key, [...(byField.get(key) ?? []), { path, info, parts }]);
  }
  /** @type {ReturnType<typeof refCells>} */
  const out = [];
  for (const [fieldId, list] of byField) {
    const field = fields.find((f) => f.id === fieldId);
    const opponent = field?.credit?.to === 'opponent' && sideIds.length === 2;
    // Ordered by the side that broke the rule, so each count sits under that side.
    const ordered = opponent ? sideIds.flatMap((by) => list.filter((x) => x.parts?.side === by)) : list;
    for (const { path, info, parts } of ordered) {
      const by = parts?.side ?? null;
      const label = field && by ? `${field.label} by ${sideLabel(by, labels)}` : field?.label ?? info.label;
      let hint = '';
      if (field && typeof field.points === 'number' && field.points !== 0) {
        const to = opponent ? sideIds.find((id) => id !== by) : undefined;
        const points = `${field.points} ${Math.abs(field.points) === 1 ? 'point' : 'points'} each`;
        hint = to ? `${sideLabel(to, labels)} gets ${points}` : points;
      }
      out.push({ path, side: by, label, hint, kind: info.kind, min: info.min ?? 0, max: info.max ?? null });
    }
  }
  return out;
}

/** "34 s ago", "28 min ago", as the desk's formatAgo() says it. @param {number} ms */
const ago = (ms) => (ms < 60_000 ? `${Math.round(ms / 1000)} s ago` : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min ago` : `${Math.round(ms / 3_600_000)} h ago`);

/**
 * One row of the stations table.
 * @param {{ lastSeenMsAgo: number | null }} station
 * @param {{ rev: number, final?: boolean, enteredAt?: string } | undefined} entry
 * @param {string | undefined} lost the reason it was marked lost
 * @param {(iso: string) => string} time
 * @param {{ entered: number, total: number } | null} [n] how many of its values the tablet sent
 * @returns {{ tablet: { ok: boolean, text: string }, entry: string, sent: string }}
 */
export function stationRow(station, entry, lost, time, n = null) {
  const ms = station.lastSeenMsAgo;
  const tablet = ms === null ? { ok: false, text: 'Not signed in' } : ms < 20_000 ? { ok: true, text: 'Here' } : { ok: false, text: `Asleep, last seen ${ago(ms)}` };
  const part = n ? `, ${enteredWords(n)}` : '';
  const words = !entry ? (lost !== undefined ? 'Marked lost' : 'Nothing sent') : lost !== undefined && !entry.final ? `Marked lost. What it sent stands${part}` : `Sent${part}`;
  const sent = entry?.final && entry.enteredAt ? time(entry.enteredAt) : 'Not sent';
  return { tablet, entry: words, sent };
}

/** How many of its values a station's tablet sent, as the desk counts them. @param {{ entered: number, total: number }} n */
export function enteredWords(n) {
  return `${n.entered} of ${n.total} entered`;
}

/** The points earned from the other side's fouls, as the breakdown row reads it. */
export const PENALTY_EARNED = 'Penalty points earned';

/**
 * The breakdown table: points by part for each side, then the total.
 * @param {Record<string, Array<{ period: string, points: number }>>} parts by side id, from the review view
 * @param {Record<string, number>} totals
 * @param {{ periods: PeriodInfo[] } | null} timing
 * @returns {{ sides: string[], rows: Array<{ id: string, label: string, values: Record<string, string>, total: boolean }> } | null}
 */
export function refBreakdown(parts, totals, timing) {
  const sides = Object.keys(totals);
  const view = breakdownView(/** @type {any} */ ({ sides: sides.map((id) => ({ id, parts: parts[id] ?? [] })) }), /** @type {any} */ (timing));
  if (!view) return null;
  const rows = view.rows.map((r) => (r.id === 'penalty' ? { ...r, label: PENALTY_EARNED } : r));
  rows.push({ id: 'total', label: 'Total', values: Object.fromEntries(sides.map((id) => [id, String(totals[id] ?? 0)])), total: true });
  return { sides, rows };
}
