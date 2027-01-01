/** The match board's facts, kept pure so tests read them without a page: who has counted, what each tile says, and the footer. */

import { matchLengthSec, type SeasonPack } from '@openarena/schemas';
import { waitingFor, type DeskCrewView, type HoldState, type MatchRecord, type ScorerStationDefinition, type Waiting, type WaitTablet } from '@openarena/domain';
import { startMs } from '../../lib/coreClock.js';

export interface BoardStation {
  stationId: string;
  label: string;
  side: string;
  here: boolean;
  lastSeenMsAgo: number | null;
}

/** Each scorer tablet, with whether its count is in. One marked lost counts as in, and says so unless its count came. */
export function waitTablets(stations: readonly BoardStation[], sentFinal: readonly string[], lost: readonly string[]): WaitTablet[] {
  return stations.map((s) => ({ id: s.stationId, label: s.label.toUpperCase(), here: s.here, done: sentFinal.includes(s.stationId) || lost.includes(s.stationId), ...(lost.includes(s.stationId) && !sentFinal.includes(s.stationId) ? { lost: true } : {}) }));
}

/** When the match clock reached 0:00: the length of the match, or the moment this page first saw it over when it was ended early. */
export function overAt(pack: SeasonPack | null, record: Pick<MatchRecord, 'state' | 'startedAt'> | undefined, firstSeen: number | null): number | null {
  if (!record?.startedAt || !['scoring', 'underReview', 'committed'].includes(record.state)) return null;
  const full = pack ? startMs(record.startedAt) + matchLengthSec(pack) * 1000 : null;
  if (full === null) return firstSeen;
  return firstSeen === null ? full : Math.min(full, firstSeen);
}

/** A clock that counts up: "3:10", or "1:04:10" past an hour. */
export function sinceClock(from: string | null, now: number): string {
  const at = from ? Date.parse(from) : Number.NaN;
  if (!Number.isFinite(at)) return '';
  const s = Math.max(0, Math.floor((now - at) / 1000));
  const two = (n: number) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

export interface BoardFacts {
  programId: string;
  record: MatchRecord | undefined;
  short: string;
  next: string | null;
  tablets: WaitTablet[];
  why: readonly string[];
  hold: HoldState | null | undefined;
  emergencyAt: string | null;
  stoppedAt: string | null;
  over: number | null;
  postable: number | null;
  crew: DeskCrewView | null;
  now: number;
}

export function boardWaiting(f: BoardFacts): Waiting | null {
  return waitingFor({
    programId: f.programId,
    emergencyAt: f.emergencyAt,
    hold: f.hold ?? null,
    match: f.record ? { short: f.short, state: f.record.state, stoppedAt: f.stoppedAt } : null,
    next: f.next,
    tablets: f.tablets,
    canStart: f.why.length === 0,
    overAt: f.over,
    postableAt: f.postable,
    crew: f.crew,
    now: f.now,
  });
}

/** Why the result may not be posted yet at an event with a crew, and whether the desk may post it now. */
export function crewCanPost(crew: DeskCrewView): boolean {
  if (crew.head.mode === 'desk') return crew.match.state === 'underReview' && (!crew.announce.needed || crew.announce.done);
  return crew.submit.state === 'submitted' && crew.canPost;
}

/** A head referee tablet has the job, so the core takes the head referee's decisions from that tablet only. */
export const headElsewhere = (crew: DeskCrewView | null): boolean => crew !== null && crew.head.mode === 'tablet' && crew.head.holder !== 'you';

/** What blocks the result, in the words of an event with a crew: there the head referee goes on without a tablet, not the desk. */
export const crewBlocker = (text: string): string => text.replace('mark the station lost with a reason', 'the head referee presses GO WITHOUT');

/** The head referee tablet is gone, or did not come back after a restart, while everybody waits for its Submit. */
export function headRefereeLost(crew: DeskCrewView | null, state: MatchRecord['state'] | undefined): boolean {
  return Boolean(crew && crew.head.mode === 'tablet' && crew.head.link !== 'here' && crew.submit.state !== 'submitted' && (state === 'scoring' || state === 'underReview'));
}

/** "9 fouls and 1 red card are saved here." */
export function savedHere(crew: DeskCrewView): string {
  const n = (count: number, one: string) => (count > 0 ? [`${count} ${one}${count === 1 ? '' : 's'}`] : []);
  const card = (kind: string) => crew.cards.filter((c) => c.card === kind).length;
  const parts = [...n(crew.fouls, 'foul'), ...n(card('red'), 'red card'), ...n(card('yellow'), 'yellow card'), ...n(card('warning'), 'warning')];
  const total = crew.fouls + crew.cards.length;
  if (parts.length === 0) return 'No fouls and no cards are saved here.';
  const last = parts.pop()!;
  return `${parts.length > 0 ? `${parts.join(', ')} and ${last}` : last} ${total === 1 ? 'is' : 'are'} saved here.`;
}

export interface SendBackChoice {
  id: 'card' | 'score' | 'missing' | 'other';
  label: string;
  why: string;
}
export const SEND_BACK_CREW: readonly SendBackChoice[] = [
  { id: 'card', label: 'Wrong card', why: 'Team, color or rule' },
  { id: 'score', label: 'Wrong score', why: 'A number looks wrong' },
  { id: 'other', label: 'Other', why: 'Type it' },
];
export const SEND_BACK_SCORERS: readonly SendBackChoice[] = [
  { id: 'score', label: 'Wrong score', why: 'A number looks wrong' },
  { id: 'missing', label: 'Not complete', why: 'Something is missing' },
  { id: 'other', label: 'Other', why: 'Type it' },
];

/** What a scorer tablet shows when the desk sends a match back. */
export function sendBackText(choice: SendBackChoice, typed: string): string {
  return choice.id === 'other' ? typed.trim() : `${choice.why}.`;
}

/** The side a tablet belongs to, for the color of its mark. */
export const sideOf = (stations: ReadonlyArray<Pick<ScorerStationDefinition, 'stationId' | 'side'>>, id: string): string => stations.find((s) => s.stationId === id)?.side ?? '';
