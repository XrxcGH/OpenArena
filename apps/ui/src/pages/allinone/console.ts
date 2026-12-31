/**
 * The match console's words and numbers, kept pure so tests read them without
 * a page: the start gate, the review heading, each tablet's line, the values a
 * station has entered, the mini rail, the committed breakdown, and what each
 * connected screen shows. Nothing here sends anything; Stop All, Emergency,
 * Disable, and a team STOP never pass through this file.
 */

import {
  type SubmitState,
  EMERGENCY_LABELS,
  PLAYOFF_SAYS,
  RESULT_SEC,
  STATUS_CARD_LABELS,
  computeSideScores,
  crowdFeature,
  lostPartWords,
  matchShort,
  message,
  outcomeWords,
  publicPlayoffs,
  screenTimes,
  stationEntered,
  readClock,
  formatClock,
  isPlayoffLevel,
  isPracticeMatch,
  type EmergencyKind,
  type MatchRecord,
  type MatchResult,
  type OpenArenaState,
  type PublicPlayoffs,
  type RefereeValue,
  type StationZeros,
  type ScreenBreak,
  type ScreenSeen,
  type ScorerStationDefinition,
  type Side,
  type StationEntered,
  type StationEntry,
  type StatusCardKind,
} from '@openarena/domain';
// @ts-expect-error The screens are plain JavaScript; the desk names what they show by their own order.
import { screenOrder } from '../../../../../surfaces/shared/screen-order.js';
import type { SeasonPack } from '@openarena/schemas';
import { formatAgo } from '../robotApi.js';
import { startMs } from '../../lib/coreClock.js';
import { timeOf } from '../../lib/time.js';

/** A tablet as the console sees it. */
export interface TabletSeen {
  stationId: string;
  label: string;
  lastSeenMsAgo: number | null;
  here?: boolean;
  queued?: number | null;
  held?: number | null;
  contested?: boolean;
}


/**
 * Why Start match is off, in sentences. A tablet that never signed in is told
 * to sign in; a tablet that signed in and went quiet is told to wake up, with
 * when it was last heard from. Empty when it may start (or while the console
 * view is unknown: the core still refuses then).
 */
export function startWhy(start: { missing: Array<{ stationId: string; label: string }>; blockers: string[] } | null | undefined, tablets: readonly TabletSeen[] = []): string[] {
  if (!start) return [];
  const seen = new Map(tablets.map((t) => [t.stationId, t]));
  const notSignedIn: string[] = [];
  const asleep: string[] = [];
  for (const m of start.missing) {
    const t = seen.get(m.stationId);
    if (t && t.lastSeenMsAgo !== null) asleep.push(`${m.label} (last seen ${formatAgo(t.lastSeenMsAgo)})`);
    else notSignedIn.push(m.label);
  }
  return [
    ...start.blockers,
    notSignedIn.length > 0 ? `Start waits for these tablets to sign in: ${notSignedIn.join(', ')}.` : '',
    asleep.length > 0 ? `Start waits for these tablets to wake up: ${asleep.join(', ')}.` : '',
  ].filter((s) => s !== '');
}

/** A tablet's cell in the stations table: a tone for the icon and color, and words that carry the meaning alone. */
export function tabletLine(t: TabletSeen): { tone: 'ok' | 'warn' | 'off'; text: string } {
  const extra: string[] = [];
  if (t.held && t.held > 0) extra.push(`${t.held} ${t.held === 1 ? 'entry' : 'entries'} not sent`);
  if (t.queued && t.queued > 0) extra.push(`${t.queued} waiting to send`);
  if (t.contested) extra.push('another tablet is waiting');
  const tail = extra.length > 0 ? `, ${extra.join(', ')}` : '';
  const here = t.here ?? (t.lastSeenMsAgo !== null && t.lastSeenMsAgo <= 20_000);
  if (here) return { tone: extra.length > 0 ? 'warn' : 'ok', text: `Here${tail}` };
  if (t.lastSeenMsAgo === null) return { tone: 'off', text: `Not signed in${tail}` };
  return { tone: 'warn', text: `Screen asleep? Last seen ${formatAgo(t.lastSeenMsAgo)}${tail}` };
}

/**
 * The heading while a match waits for its result: how many scorer stations
 * sent final, then that the head referee may commit. A station marked lost
 * counts as in. With a crew the head referee sends the score, and the desk posts it. The match state word stays in the log; this is what the desk reads.
 */
export function reviewHeading(review: { sentFinal: readonly string[]; stations: number; lost?: readonly string[]; blockers?: readonly string[]; crew?: SubmitState }): string {
  const lost = review.lost ?? [];
  const inCount = new Set([...review.sentFinal, ...lost]).size;
  // With no scorer stations there is nothing to wait for.
  if (inCount >= review.stations && review.crew) return review.crew === 'submitted' ? 'Ready for the desk to post' : 'Ready for the head referee to send';
  if (inCount >= review.stations) return (review.blockers ?? []).length > 0 ? 'Ready for the head referee' : 'Ready for the head referee to commit';
  return `${review.sentFinal.length} of ${review.stations} stations sent final`;
}

/** The End early confirm: the question, and what happens. The route it runs is unchanged. */
export function endEarlyWords(name: string): { title: string; body: string } {
  return { title: `End ${name} now?`, body: 'The clock stops and scorers score what was played.' };
}

/** Whether the head referee checked the fouls, for the desk. The review state never says it: it only means the scorers are done. */
export function foulsLine(checked: { at: string } | null | undefined, timeZone?: string): string {
  return checked ? `Fouls checked at ${timeOf(checked.at, timeZone)}.` : 'The head referee has not checked the fouls yet.';
}

/** Who committed a score, from the role in the log. A correction replaces it, and only an Official corrects. */
export function committedLine(by: string | undefined, corrected: boolean, time: string): string {
  if (corrected) return `Corrected by an Official at ${time}`;
  const who = by === 'desk' ? ' by the desk' : by === 'official' || by === 'headReferee' ? ' by the head referee' : '';
  return `Committed${who} at ${time}`;
}

/** The Mark lost dialog for one station: its name, and what to know before it is marked. */
export function lostWords(label: string, s: { here: boolean; sent: Omit<StationEntered, 'stationId'> | null }): { title: string; warn: string[]; yes: string } {
  return {
    title: `Mark ${label} lost?`,
    warn: [...(s.here ? [`${label} is connected now. Ask the scorer to send final first.`] : []), s.sent ? lostPartWords(s.sent) : 'It sent nothing. The head referee then sets its values, or scores them as zero.'],
    yes: `Mark ${label} lost`,
  };
}

/** The desk's open questions: the station the Mark lost dialog is about, and whether the commit sheet is up. */
export interface OpenDialogs {
  losing: string | null;
  committing: boolean;
}

/** What stays open: a station no longer waited for closes its dialog, and a match that left the review closes both. */
export function openDialogs(open: OpenDialogs, now: { inReview: boolean; missing: readonly string[] }): OpenDialogs {
  return { losing: now.inReview && open.losing !== null && now.missing.includes(open.losing) ? open.losing : null, committing: now.inReview && open.committing };
}

/** What the review says about a result besides its values: the core's private marks and checks. */
export interface ResultFacts {
  totals: Record<string, number>;
  dqMarks?: string[];
  noShows?: Array<{ team: string; counts: string }>;
  foulsChecked?: { byRole: string; at: string } | null;
  /** Set where a disqualified team's alliance loses the playoff match: the sides a no-show already costs it. */
  dqLoses?: { sides: string[] } | null;
  /** What decides a tied playoff match, by the season's tiebreakers. */
  tiebreak?: { winner: string; criterion: string } | null;
  lost?: Record<string, string>;
  sentFinal?: string[];
  entered?: StationEntered[];
  refereeValues?: RefereeValue[];
  zeroed?: StationZeros[];
}

/** One row of what the head referee set. `saw` has its values by path, and goes with Drop, so the core refuses one that changed since. `over` is true when a scorer sent another value. */
export interface RefereeRow {
  label: string;
  who: string;
  saw: Record<string, Record<string, RefereeValue['value']>>;
  over: boolean;
  reason: string;
}

/** Each value the head referee set, fouls aside, with who set or sent what: "Head referee 4, Red scorer 6". A lost station scored as zero is one row. */
export function refereeRows(values: readonly RefereeValue[] | undefined, station: (id: string) => string, side: (id: string) => string, zeroed: readonly StationZeros[] = []): RefereeRow[] {
  const word = (v: RefereeValue['value']) => (typeof v === 'boolean' ? (v ? 'Yes' : 'No') : typeof v === 'number' ? String(v) : v === 'none' ? 'None' : side(v));
  const rows = (values ?? []).filter((x) => !zeroed.some((z) => x.path in z.values)).map((x) => ({
    label: x.label,
    who: [`Head referee ${word(x.value)}`, ...(x.said.length > 0 ? x.said.map((s) => `${station(s.stationId)} ${word(s.value)}`) : ['no scorer sent one'])].join(', '),
    saw: { [x.path]: Object.fromEntries([['headReferee', x.value], ...x.said.map((s) => [s.stationId, s.value])]) },
    over: x.said.some((s) => s.value !== x.value),
    reason: `Dropped the head referee's value on ${x.label}, which was ${word(x.value)}.`.slice(0, 200),
  }));
  const zeros = zeroed.map((z) => ({
    label: `${station(z.stationId)}: ${Object.keys(z.values).length} ${Object.keys(z.values).length === 1 ? 'value' : 'values'} scored as zero`,
    who: 'It was marked lost and sent nothing.',
    saw: Object.fromEntries(Object.entries(z.values).map(([p, v]) => [p, { headReferee: v }])),
    over: false,
    reason: `Dropped the zeros for ${station(z.stationId)}, which was marked lost.`.slice(0, 200),
  }));
  return [...rows, ...zeros];
}

/** The desk's commit sheet: the score, each disqualified team, no-show, and lost station, and the question when the fouls are not checked. */
export function commitWords(name: string, v: ResultFacts, sides: ReadonlyArray<{ id: string; teams: string[] }>, station: (id: string) => string, side: (id: string) => string): { title: string; scores: string; lines: string[]; ask: string | null; yes: string } {
  const noShows = v.noShows ?? [];
  const zero = noShows.filter((n) => n.counts === 'zero').map((n) => n.team);
  const uncounted = noShows.filter((n) => n.counts !== 'zero').map((n) => n.team);
  const dq = (v.dqMarks ?? []).filter((t) => !zero.includes(t));
  const them = (teams: string[]) => (teams.length === 1 ? 'that team' : 'those teams');
  const noShow = (id: 'review.noShowZero' | 'review.noShowOut', teams: string[]) => `${message(id).what} ${message(id).todo}`.replace('{teams}', teams.join(', ')).replace('{them}', them(teams));
  const lines = [dq.length > 0 ? `Disqualified: ${dq.join(', ')}. ${dq.length === 1 ? 'That team gets' : 'Those teams get'} 0 points and 0 ranking points for this match.` : zero.length > 0 ? 'No other team disqualified.' : 'No team disqualified.'];
  if (zero.length > 0) lines.push(noShow('review.noShowZero', zero));
  if (uncounted.length > 0) lines.push(noShow('review.noShowOut', uncounted));
  const losing = v.dqLoses ? sides.filter((s) => v.dqLoses!.sides.includes(s.id) || s.teams.some((t) => dq.includes(t))) : [];
  if (v.dqLoses) {
    if (losing.length === 1) lines.push(`${side(losing[0]!.id)} has a disqualified team, so it loses this playoff match.`);
    if (losing.length > 1) lines.push('Both sides have a disqualified team, so this playoff match is a tie.');
  }
  if (losing.length === 0 && v.tiebreak) lines.push(`${side(v.tiebreak.winner)} wins on ${v.tiebreak.criterion}.`);
  for (const id of Object.keys(v.lost ?? {})) {
    if (v.sentFinal?.includes(id)) continue;
    const sent = v.entered?.find((e) => e.stationId === id);
    lines.push(`${station(id)} was marked lost.${sent ? ` ${lostPartWords(sent)}` : ''}`);
  }
  const ranked = sides.map((s) => ({ id: s.id, n: v.totals[s.id] ?? 0 })).sort((a, b) => b.n - a.n);
  const [a, b] = ranked;
  const lead = a && b ? (a.n === b.n ? ' Tied.' : ` ${side(a.id)} leads by ${a.n - b.n}.`) : '';
  const checked = Boolean(v.foulsChecked);
  return {
    title: `Commit ${name}?`,
    scores: `${sides.map((s) => `${side(s.id)} ${v.totals[s.id] ?? 0}`).join(', ')}.${lead}`,
    lines,
    ask: checked ? null : `${message('aio.foulsNotChecked').what} ${message('aio.foulsNotChecked').todo}`,
    yes: checked ? 'Yes, commit it' : 'Commit anyway',
  };
}

/** How many of its values a station's tablet sent. A zero sent on purpose counts, as on the head referee panel. */
export function stationValues(
  pack: SeasonPack,
  station: Pick<ScorerStationDefinition, 'stationId' | 'side' | 'fields'>,
  sides: ReadonlyArray<{ id: string; teams: string[] }>,
  entry: Pick<StationEntry, 'flat'> | null | undefined,
): { entered: number; total: number } {
  return stationEntered(pack, station, sides, entry);
}

/** A side's team numbers, with No-show beside a team that did not come. */
export function sideTeams(side: Pick<Side, 'teams' | 'noShows'>): string[] {
  return side.teams.map((t) => (side.noShows?.some((n) => n.team === t) ? `${t} (no-show)` : t));
}

/** The teams a station scores, for the stations table: its side's teams, or "Field" for shared elements. */
export function stationTeams(station: Pick<ScorerStationDefinition, 'side'>, sides: ReadonlyArray<Pick<Side, 'id' | 'teams' | 'noShows'>>): string {
  if (station.side === 'field') return 'Field';
  const own = sides.find((s) => s.id === station.side);
  const teams = own ? sideTeams(own) : [];
  return teams.length > 0 ? teams.join(' ') : 'No teams';
}

export interface MiniSegment {
  id: string;
  label: string;
  flex: number;
  gap: boolean;
  state: 'done' | 'now' | 'next';
  fill: number;
}

/**
 * The console's mini rail: one segment per period, sized by its length, a
 * transition drawn as a gap with no word. Before the start nothing is filled;
 * after the clock every segment is done. A stopped match shows no position.
 */
export function miniRail(pack: Pick<SeasonPack, 'periods' | 'clockAxis'> | null, record: Pick<MatchRecord, 'state' | 'startedAt'> | null | undefined, nowMs: number): { segments: MiniSegment[]; current: number; done: boolean } {
  if (!pack || pack.periods.length === 0) return { segments: [], current: -1, done: false };
  const skips = new Set(pack.clockAxis.skipsPeriods ?? []);
  const periods = [...pack.periods].sort((a, b) => a.startSec - b.startSec);
  const length = periods.reduce((max, p) => Math.max(max, p.endSec), 0);
  const started = record?.startedAt ? startMs(record.startedAt) : Number.NaN;
  const state = record?.state ?? 'scheduled';
  let t: number | null = null;
  if (state === 'running' && Number.isFinite(started)) t = Math.max(0, (nowMs - started) / 1000);
  else if (state === 'scoring' || state === 'underReview' || state === 'committed' || state === 'posted') t = Number.POSITIVE_INFINITY;
  const done = t !== null && t >= length;
  const segments = periods.map((p): MiniSegment => {
    const gap = skips.has(p.id);
    let st: MiniSegment['state'] = 'next';
    let fill = 0;
    if (t !== null && t >= p.endSec) {
      st = 'done';
      fill = 1;
    } else if (t !== null && t >= p.startSec) {
      st = 'now';
      fill = Math.min(1, (t - p.startSec) / Math.max(1e-9, p.endSec - p.startSec));
    }
    return { id: p.id, label: gap ? '' : p.label, flex: p.endSec - p.startSec, gap, state: st, fill };
  });
  return { segments, current: done ? -1 : segments.findIndex((s) => s.state === 'now'), done };
}

/** The clock and its word for the field card, or null when the match is not on the clock. */
export function consoleClock(pack: Pick<SeasonPack, 'periods' | 'clockAxis'> | null, record: Pick<MatchRecord, 'state' | 'startedAt'> | null | undefined, nowMs: number): { word: string; time: string } | null {
  if (!pack || !record) return null;
  if (record.state === 'loaded' || record.state === 'replayPending') return { word: 'Ready', time: formatClock(readClock(pack, 0).displaySec) };
  if (record.state === 'running' && record.startedAt) {
    const c = readClock(pack, nowMs - startMs(record.startedAt));
    return { word: c.period?.label ?? (c.ended ? 'Match over' : ''), time: formatClock(c.displaySec) };
  }
  return null;
}

export interface BreakdownRow {
  id: string;
  label: string;
  values: string[];
  total?: boolean;
}

/**
 * A committed result by part, one column per side: each period, points from
 * no one period, penalty points earned ("+10"), ranking points, then the
 * total. A playoff match earns no ranking points, so it has no row for them.
 * Null for a result with no breakdown (copied from a field system).
 */
export function breakdownRows(pack: Pick<SeasonPack, 'periods'> & Parameters<typeof computeSideScores>[0], result: Pick<MatchResult, 'sides' | 'breakdown'>, level = 'qualification'): BreakdownRow[] | null {
  const ids = result.sides.map((s) => s.id);
  let parts: Record<string, Array<{ period: string; points: number }>> = Object.fromEntries(result.sides.filter((s) => s.parts).map((s) => [s.id, s.parts!]));
  if (Object.keys(parts).length !== ids.length) {
    if (Object.keys(result.breakdown?.sides ?? {}).length === 0) return null;
    const scores = computeSideScores(pack, ids, result.breakdown);
    parts = Object.fromEntries(ids.map((id) => [id, scores[id]?.parts ?? []]));
  }
  const order = parts[ids[0]!]?.map((p) => p.period) ?? [];
  const labels = new Map(pack.periods.map((p) => [p.id, p.scoreLabel ?? p.label]));
  const value = (id: string, period: string) => parts[id]?.find((p) => p.period === period)?.points ?? 0;
  const rows: BreakdownRow[] = [];
  for (const period of order) {
    const values = ids.map((id) => value(id, period));
    if (period === 'any' && values.every((v) => v === 0)) continue;
    if (period === 'penalty') rows.push({ id: period, label: 'Penalty points earned', values: values.map((v) => `+${v}`) });
    else rows.push({ id: period, label: period === 'any' ? 'Other points' : (labels.get(period) ?? period), values: values.map(String) });
  }
  if (!isPlayoffLevel(level)) rows.push({ id: 'rank', label: 'Ranking points', values: result.sides.map((s) => String(Object.values(s.rankingPoints ?? {}).reduce((a, b) => a + b, 0))) });
  rows.push({ id: 'total', label: 'Total', values: result.sides.map((s) => String(s.score)), total: true });
  return rows;
}

/** "Red wins by 23", "Tie at 64", "Blue wins by disqualification", or the winner alone when there are more than two sides. */
export function winnerLine(result: Pick<MatchResult, 'sides' | 'result' | 'outcome'>, label: (id: string) => string): string {
  if (result.outcome) return outcomeWords(result, label);
  const sorted = [...result.sides].sort((a, b) => b.score - a.score);
  const [a, b] = sorted;
  if (!a) return '';
  if (result.result?.tie || (b && a.score === b.score && !result.result?.winner)) return `Tie at ${a.score}`;
  const winner = result.result?.winner ?? a.id;
  const w = result.sides.find((s) => s.id === winner) ?? a;
  const runnerUp = sorted.find((s) => s.id !== w.id);
  return runnerUp ? `${label(w.id)} wins by ${w.score - runnerUp.score}` : `${label(w.id)} wins`;
}

/** What a main screen shows, as far as the desk names it. */
export interface Shown {
  kind: 'match' | 'result' | 'loaded' | 'again' | 'selection' | 'card' | 'break' | 'turns';
  record: Pick<MatchRecord, 'state' | 'match' | 'endedAt'> | null;
  break?: { title: string } | null;
}

/** What the audience display of this field shows, by the display's own order. No field: a display opened without one. */
export function shownOn(state: OpenArenaState, fieldId: string | null, nowMs: number, plannedBreak: ScreenBreak | null = null): Shown {
  return (screenOrder as (state: object, nowMs: number, opts: object) => Shown)({ ...state, results: state.scoring.results, playoffs: publicPlayoffs(state), screens: { ...screenTimes(state), break: plannedBreak } }, nowMs, { fieldId });
}

/** What one field holds now, for the Screens card. */
export interface FieldNow {
  fieldId: string;
  fieldLabel: string;
  record: Pick<MatchRecord, 'state' | 'match' | 'endedAt'> | null;
  /** The running clock, "TELEOP 1:12". */
  clock: string;
  next: Pick<MatchRecord, 'match'> | null;
  /** What the audience display puts first (surfaces/shared/screen-order.js, the one order the display itself uses). */
  shown: Shown;
  /** What the audience display shows with no match on the field and none next (idleWords). */
  idle?: string;
  /** The bracket has its champion and nothing is left to play, as the timer says (surfaces/shared/model.js allPlayed). */
  allPlayed?: boolean;
}

const KIND_LABEL: Partial<Record<ScreenSeen['kind'], string>> = { display: 'Audience display', pit: 'Pit display', timer: 'Timer', testcard: 'Test card' };

function stationWord(id: string): string {
  const m = /^([a-z]+)(\d+)$/i.exec(id);
  return m ? `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]}` : id;
}

/** What the audience display shows between matches once none is next: the playoffs, else the rankings. */
export function idleWords(playoffs: PublicPlayoffs | null, ranked: boolean): string {
  const champion = playoffs?.bracket?.champion ?? null;
  if (playoffs?.bracket) return champion === null ? 'Playoff bracket' : `Playoff bracket, ${PLAYOFF_SAYS.champion(champion).replace('.', '')}`;
  if (playoffs) return 'Alliance selection';
  return ranked ? 'Rankings' : 'Standby';
}

/** What a display itself says it draws goes first for the pages the desk can choose or switch off. */
function displayWords(f: FieldNow, card: StatusCardKind | null, seen?: Pick<ScreenSeen, 'shows' | 'item'>): string {
  const { kind, record: r } = f.shown;
  const drawn = crowdFeature(seen?.shows ?? '');
  if (drawn && (seen!.item !== undefined || (kind === 'turns' && drawn.id !== 'upNext'))) return drawn.name[0] + drawn.name.slice(1).toLowerCase();
  if (kind === 'card' && card) return cardWords(card);
  if (kind === 'break') return `${f.shown.break?.title ?? 'Break'} clock`;
  if (kind === 'selection') return 'Alliance selection';
  if (!r) return f.next ? `Up next ${matchShort(f.next.match)}` : (f.idle ?? 'Standby');
  const short = matchShort(r.match);
  if (kind === 'result') return `${short}, final score`;
  if (kind === 'again') return `${short}, played again`;
  if (kind === 'loaded') return `${short}, setting up`;
  if (r.state === 'running') return `${short}, live score`;
  if (r.state === 'aborted') return `${short}, stopped`;
  if (r.endedAt) return `${short}, thank you`;
  if (r.state === 'scoring') return `${short}, scorers entering`;
  if (r.state === 'committed') return `${short}, committed`;
  return `${short}, under review`;
}

const cardWords = (kind: StatusCardKind) => `${STATUS_CARD_LABELS[kind]} card`;

function timerWords(f: FieldNow): string {
  const r = f.record;
  if (!r) return f.allPlayed && !f.next ? message('surface.allPlayed').what.replace('.', '') : 'Waiting for the next match';
  if (r.state === 'running') return f.clock || 'Running';
  if (r.state === 'loaded' || r.state === 'replayPending') return `${matchShort(r.match)}, ready`;
  if (r.state === 'aborted') return 'Stopped';
  return 'Match over';
}

/** Whether the timers in one row can be heard, from those that have said so: ", sound on", ", sound off", ", sound on at 1 of 2". */
function soundWords(sound: boolean[]): string {
  const on = sound.filter(Boolean).length;
  if (sound.length === 0) return '';
  if (on === 0) return ', sound off';
  return on === sound.length ? ', sound on' : `, sound on at ${on} of ${sound.length}`;
}

/**
 * Each connected screen, once per name, kind, field, and station, with what it
 * shows now. `any` is what a screen opened without a field follows. `card` is the status card that is up.
 * `emergency` is the message that covers every screen but the test card. Tablets are left out: the stations table names them.
 */
export function screenRows(screens: readonly ScreenSeen[], fields: readonly FieldNow[], card: StatusCardKind | null = null, any: FieldNow | null = fields[0] ?? null, emergency: EmergencyKind | null = null): Array<{ key: string; label: string; shows: string }> {
  const groups = new Map<string, { s: ScreenSeen; n: number; sound: boolean[] }>();
  for (const s of screens) {
    if (!KIND_LABEL[s.kind]) continue;
    const key = `${s.kind}|${s.field ?? ''}|${s.station ?? ''}${s.name ? `|${s.name}` : ''}`;
    const g = groups.get(key);
    const sound = s.sound === undefined ? [] : [s.sound];
    if (g) {
      g.n += 1;
      g.sound.push(...sound);
    } else groups.set(key, { s, n: 1, sound });
  }
  const order: Array<ScreenSeen['kind']> = ['display', 'pit', 'timer', 'testcard'];
  return [...groups.entries()]
    .sort(([, a], [, b]) => order.indexOf(a.s.kind) - order.indexOf(b.s.kind))
    .map(([key, { s, n, sound }]) => {
      const f = fields.find((x) => x.fieldId === s.field) ?? any;
      const where = s.station ? stationWord(s.station) : s.field && f ? f.fieldLabel : '';
      const label = `${s.name ? `${s.name}: ` : ''}${KIND_LABEL[s.kind]}${where ? `, ${where}` : ''}${n > 1 ? ` (${n})` : ''}`;
      let shows = 'Test card';
      if (emergency && s.kind !== 'testcard') shows = `Emergency message: ${EMERGENCY_LABELS[emergency]}${soundWords(sound)}`;
      else if (s.kind === 'display') shows = f ? displayWords(f, card, s) : card ? cardWords(card) : 'Standby';
      else if (s.kind === 'timer') shows = `${f ? timerWords(f) : 'Waiting for the next match'}${soundWords(sound)}`;
      else if (s.kind === 'pit') {
        const now = fields.map((x) => x.record).find((r) => r && r.state !== 'posted');
        const next = fields.map((x) => x.next).find(Boolean);
        shows = [card ? cardWords(card) : now ? `Now ${matchShort(now.match)}` : '', next ? `on deck ${matchShort(next.match)}` : ''].filter(Boolean).join(', ') || 'Rankings and schedule';
        shows = shows[0]!.toUpperCase() + shows.slice(1);
      }
      return { key, label, shows };
    });
}

/** The line under the projector preview: what the audience sees next. */
export function projectorThen(state: MatchRecord['state'] | null, practice = false, resultSec = RESULT_SEC, fun: boolean | 'ended' = false, untilNext = false): string {
  // A practice match has no post: its final score shows at the commit.
  if (fun === 'ended') return `Thank you for ${resultSec} s, then Up next`;
  if (fun && (state === 'running' || state === 'scoring' || state === 'underReview')) return 'The score when you show it, or a thank you';
  if (practice && state === 'running') return 'Under review, then the final score after the commit';
  if (practice && (state === 'scoring' || state === 'underReview')) return 'The final score after the commit';
  if (practice && state === 'committed') return untilNext ? 'The final score until the next match' : `The final score for ${resultSec} s, then Up next`;
  if (state === 'running') return 'Under review, then the final after you post';
  if (state === 'scoring' || state === 'underReview') return 'The final score after the commit and your post';
  if (state === 'committed') return untilNext ? 'After you post: the final score until the next match' : `After you post: the final score for ${resultSec} s, then Up next`;
  if (state === 'loaded' || state === 'replayPending') return 'The live score once you start';
  return '';
}

/** Cycle limits for the pace of play, the same as the screens use: shorter or longer cycles are not real cycles. */
const PACE = { minCycleSec: 90, maxCycleSec: 20 * 60, longestCycleSec: 45 * 60, cycles: 8 };
const UPCOMING_STATES = new Set(['scheduled', 'loaded', 'replayPending']);

function medianOf(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

type Timed = Pick<MatchRecord, 'startedAt' | 'match'>;

/** The pace of play in seconds over these matches, or null: the screens' cycleSeconds. A schedule that plans long gaps has long cycles. */
function paceOf(records: Timed[]): number | null {
  const sorted = (times: Array<string | null>) => times.map((t) => Date.parse(t ?? '')).filter(Number.isFinite).sort((a, b) => a - b);
  const gaps = (ms: number[]) => ms.slice(1).map((t, i) => (t - ms[i]!) / 1000);
  const planned = gaps(sorted(records.map((r) => r.match.scheduledStart)));
  const limit = Math.max(PACE.maxCycleSec, Math.min(PACE.longestCycleSec, planned.length ? medianOf(planned) * 1.5 : 0));
  const recent = gaps(sorted(records.map((r) => r.startedAt))).filter((sec) => sec >= PACE.minCycleSec && sec <= limit).slice(-PACE.cycles);
  return recent.length ? medianOf(recent) : null;
}

/**
 * When a match on this field starts, as the audience display, pit, and timer
 * show it (surfaces/shared/model.js upcomingWithTimes, held equal by a test):
 * an estimate from the pace of play once there is one, never earlier than now
 * or the published time; else the published time, or now for a playoff match
 * past its time, because OpenArena made that time itself. A playoff match has no pace: its plan holds the breaks. The playoff matches
 * after it follow as far apart as they were planned. A status `card` with a return time moves them all: none starts
 * before play goes on. Null when the match is not upcoming.
 */
export function upcomingStart(
  matches: { order: readonly string[]; byKey: Readonly<Record<string, Pick<MatchRecord, 'state' | 'startedAt' | 'match'>>> },
  nowMs: number,
  fieldId: string | null,
  matchKey: string,
  card: { returnAt: string | null; fieldId?: string | null } | null = null,
): { atMs: number | null; kind: 'estimate' | 'scheduled' } | null {
  const onField = (r: Pick<MatchRecord, 'match'>) => !fieldId || r.match.fieldId === fieldId;
  const upcoming = matches.order
    .map((k) => matches.byKey[k])
    .filter((r): r is NonNullable<typeof r> => Boolean(r) && UPCOMING_STATES.has(r!.state) && onField(r!))
    .sort((a, b) => Number(b.state === 'loaded') - Number(a.state === 'loaded'));
  const starts = Object.values(matches.byKey)
    .filter((r) => r.startedAt && onField(r))
    .map((r) => Date.parse(r.startedAt!))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const isBracket = (r: Timed) => (r.match.level === 'playoff' || r.match.level === 'final') && Number.isFinite(Date.parse(r.match.scheduledStart));
  const here = Object.values(matches.byKey).filter(onField);
  const pace = paceOf(here);
  /** The playoff match listed before. */
  let before: { scheduled: number; atMs: number; fieldId: string } | null = null;
  let prev = starts.length ? starts[starts.length - 1]! : null;
  const list: Array<{ matchKey: string; fieldId: string; atMs: number | null; kind: 'estimate' | 'scheduled' }> = [];
  for (const record of upcoming) {
    const scheduled = Date.parse(record.match.scheduledStart);
    let out: { atMs: number | null; kind: 'estimate' | 'scheduled' };
    const bracket = isBracket(record);
    // The plan has the breaks in it already, so a pace would count them again.
    const cycle = bracket ? null : pace;
    let least = bracket && nowMs - scheduled >= 60_000 ? nowMs : scheduled;
    if (bracket) {
      if (before) least = Math.max(least, before.atMs + Math.max(scheduled - before.scheduled, before.fieldId === record.match.fieldId ? PACE.minCycleSec * 1000 : 0));
      before = { scheduled, atMs: least, fieldId: record.match.fieldId };
    }
    if ((cycle === null || prev === null) && bracket && least > scheduled) out = { atMs: least, kind: 'estimate' };
    else if (cycle === null || prev === null) out = { atMs: Number.isFinite(scheduled) ? scheduled : null, kind: 'scheduled' };
    else {
      let at = Math.max(prev + cycle * 1000, nowMs);
      if (Number.isFinite(least)) at = Math.max(at, least);
      prev = at;
      out = { atMs: at, kind: 'estimate' };
    }
    list.push({ matchKey: record.match.matchKey, fieldId: record.match.fieldId, ...out });
  }
  const at = list.findIndex((u) => u.matchKey === matchKey);
  if (at < 0) return null;
  const { atMs, kind } = list[at]!;
  const back = Date.parse(card?.returnAt ?? '');
  // A delay on one field moves only the matches there.
  if (!(back > nowMs) || (card?.fieldId && list[at]!.fieldId !== card.fieldId)) return { atMs, kind };
  const there = list.slice(0, at + 1).filter((u) => !card?.fieldId || u.fieldId === card.fieldId);
  // The first waits for the return, and the ones after it stay as far apart as they were.
  let least = back;
  for (let i = 0; i < there.length - 1; i += 1) {
    const own = there[i]!.atMs;
    if (own === null) continue;
    least = Math.max(own, least) + Math.min(Math.max(0, (there[i + 1]!.atMs ?? own) - own), PACE.maxCycleSec * 1000);
  }
  return atMs === null || atMs >= least ? { atMs, kind } : { atMs: least, kind: 'estimate' };
}
