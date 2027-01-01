/**
 * What each page receives about the crew, exactly as the core sends it. The
 * pages work nothing out again: names of places, clock times, points, second
 * yellows, and what still locks a button all come from here.
 */

import type { CardKind, FoulKind, RefereeVote, TeamNumber } from '@openarena/event-log';
import type { MatchState } from '../match.js';
import type { CrewReferee, CrewRotation, CrewRule, CrewSetup, FoulCounts } from './crew.js';

export type CrewLink = 'here' | 'lost' | 'never';

/** Who stands at a place. `name` comes from a file in the event folder, never from the log; null when none was typed. */
export interface PlaceView {
  placeId: string;
  label: string;
  refereeId: string | null;
  name: string | null;
}

/** The coming change. `inMatches` counts matches still to be posted on this field: 1 means after the match that is open or next. */
export interface NextPlaces {
  inMatches: number;
  places: PlaceView[];
}

/** One tablet of the crew: a referee, a scorer, or the head referee. */
export interface SeatView {
  /** A `refereeId`, a scorer's `stationId`, or `headReferee`. */
  seatId: string;
  role: 'headReferee' | 'referee' | 'scorer';
  label: string;
  name: string | null;
  link: CrewLink;
  lastSeenMsAgo: number | null;
  /** True while a join code for it can be used. */
  joinOpen: boolean;
}

/** GET /api/crew: the Crew page, and the places page of the head referee. */
export interface CrewView {
  ok: true;
  /** Null: this event has no crew, and everything works as before. */
  setup: CrewSetup | null;
  /** What START WITH THE FULL CREW fills in. */
  starting: CrewSetup;
  pinSet: boolean;
  /** From the event settings (FOUL_RECORD), like everywhere else. */
  foulRecord: 'full' | 'countOnly';
  /** False where the program saves every detail. */
  countOnlyAllowed: boolean;
  foulRecordLocked: boolean;
  fields: Array<{
    fieldId: string;
    label: string;
    seats: SeatView[];
    referees: Array<CrewReferee & { name: string | null }>;
    now: PlaceView[];
    next: NextPlaces | null;
    rotation: CrewRotation;
    /** Null when the places and the crew can change now, else the sentence. */
    closed: string | null;
    head: HeadJob;
  }>;
}

export interface HeadJob {
  mode: 'tablet' | 'desk';
  /** Whether the device that asks has the job. */
  holder: 'you' | 'other' | 'nobody';
  link: CrewLink;
  lastSeenMsAgo: number | null;
}

export interface FoulView {
  foulId: string;
  version: number;
  side: string;
  kind: FoulKind;
  team: TeamNumber | null;
  /** `label` is empty when the season's list has no words for it, or the rule was typed. */
  rule: { code: string; label: string } | null;
  points: number;
  /** The side that gets the points. */
  to: string;
  placeId: string;
  /** "RED NEAR", "HEAD", "DESK": where it was made, not where that person stands now. */
  place: string;
  name: string | null;
  /** What the match clock showed, such as `1:10`; null when nobody knows. */
  clock: string | null;
  auto: boolean;
  removed: boolean;
  /** Who changed or removed it last, such as "HEAD"; null when nobody did. */
  changedBy: string | null;
}

export interface CardView {
  cardId: string;
  version: number;
  side: string;
  team: TeamNumber | null;
  alliance: number | null;
  /** What was given. */
  given: CardKind;
  /** What it is now: a second yellow is red. */
  card: CardKind;
  second: boolean;
  rule: { code: string; label: string };
  clock: string | null;
  /** True when the rule asks for a major foul on this side and there is none. Always false with count only. */
  noMajorFoul: boolean;
  /** The one text everybody reads aloud: desk and announcer. */
  aloud: string;
}

/** The match as every crew page shows it. */
export interface CrewMatchView {
  matchKey: string;
  /** "Q14". */
  short: string;
  /** "Qualification 14". */
  title: string;
  level: string;
  fieldId: string;
  state: MatchState;
  startedAt: string | null;
  sides: Array<{
    id: string;
    label: string;
    alliance: number | null;
    /** The teams that play. */
    teams: TeamNumber[];
    /** Teams of the alliance that sit out this match. They carry its cards all the same. */
    sitsOut: TeamNumber[];
    /** A yellow from an earlier match, by team; in playoffs `allianceYellow`. */
    yellow: TeamNumber[];
    allianceYellow: boolean;
    /** Teams that had a warning at this event. */
    warned: TeamNumber[];
    score: number;
    /** Playoffs, after the match: this alliance has a red card, so `score` is 0. This is what it scored on the field. */
    played?: number;
  }>;
  points: { minor: number; major: number };
  stopped: StoppedView | null;
  /** One sentence for each card that was given here to an alliance that no longer plays this match. Absent without one. */
  cardsAway?: string[];
}

export interface StoppedView {
  at: string;
  /** What the match clock showed. */
  clock: string | null;
  /** "HEAD REFEREE", "DESK"; null in an older log. */
  by: string | null;
  /** "HEAD REFEREE TABLET", "STOP KEY"; null in an older log. */
  device: string | null;
  /** Null until somebody pressed DRIVERS TOLD: ROBOTS ARE NOT STOPPED stands until then. */
  driversTold: string | null;
  /** What was decided: score what was played, or play again; null while nobody did. */
  decided: 'score' | 'replay' | null;
}

export type SubmitState = 'open' | 'submitted' | 'changed' | 'takenBack' | 'sentBack' | 'posted';

/** GET /api/referee/context: a referee tablet. */
export interface RefereeView {
  ok: true;
  now: string;
  foulRecord: 'full' | 'countOnly';
  /** The place in the open match; between matches the place in the next one. Null when this tablet has none. */
  you: (PlaceView & { sides: string[]; stationId: string | null; boxes: string[] }) | null;
  /** This tablet's coming place, only when it changes. */
  next: { inMatches: number; placeId: string; label: string } | null;
  match: CrewMatchView | null;
  /** This place's own fouls, newest first, removed ones too. Empty with count only. */
  fouls: FoulView[];
  /** This place's own count. Null with full details. */
  count: FoulCounts | null;
  rules: readonly CrewRule[];
  /** By scoring field id: how many robots of one side may have it. */
  limits: Readonly<Record<string, number>>;
  vote: RefereeVote;
  /** False before the match is over, and once it is with the desk. */
  canVote: boolean;
  submit: SubmitState;
}

/** One referee in the head referee's review. */
export interface PersonView extends PlaceView {
  vote: RefereeVote;
  fouls: number;
  link: CrewLink;
  /** The match clock at the last moment this tablet was heard; calls after it may be missing. */
  heardUntil: string | null;
  waitingSec: number;
  /** GO WITHOUT may be pressed now. */
  canGoWithout: boolean;
}

export type SubmitBlockCode = 'talk' | 'waiting' | 'noLink' | 'toPick' | 'notOver';

/** `crew` in the answer of GET /api/review: the head referee tablet, and the desk when it does that job. */
export interface HeadRefereeView {
  head: HeadJob;
  foulRecord: 'full' | 'countOnly';
  match: CrewMatchView;
  now: PlaceView[];
  next: NextPlaces | null;
  rotation: CrewRotation;
  tablets: { here: number; of: number };
  /** Those to talk to first, then those with no answer, then the rest in the order of the places. */
  people: PersonView[];
  /** Newest first, removed ones too. Empty with count only. */
  fouls: FoulView[];
  /** Count only: each tablet's count, the total in use, and whether the two agree. */
  count: { tablets: Array<{ place: string; counts: FoulCounts }>; total: FoulCounts; agrees: boolean } | null;
  cards: CardView[];
  /** Only when both alliances have a red card. */
  redFirst: { first: string; record: string } | null;
  rules: readonly CrewRule[];
  /** By scoring field id: how many robots of one side may have it. */
  limits: Readonly<Record<string, number>>;
  submit: {
    state: SubmitState;
    /** Send this back with Submit. */
    fingerprint: string;
    at: string | null;
    /** What the core still waits for. The page adds its own "5 TO SEE". */
    blockers: Array<{ code: SubmitBlockCode; count: number; says: string }>;
    sentBack: { reason: 'card' | 'score' | 'other'; text: string | null } | null;
  };
}

/** `crew` in the answer of GET /api/match/console: the desk's match page. */
export interface DeskCrewView {
  head: HeadJob;
  match: CrewMatchView;
  tablets: { here: number; of: number };
  submit: { state: SubmitState; fingerprint: string | null; at: string | null };
  fouls: number;
  cards: CardView[];
  /** What to read aloud, one line for each card. `needed` is false without a card. */
  announce: { needed: boolean; done: boolean; lines: string[] };
  canPost: boolean;
  /** Why POST SCORE is locked, or null. */
  waitingFor: string | null;
  next: NextPlaces | null;
}

/** In the public state: yellow cards teams and alliances carry, from posted results only. Absent without a crew. */
export interface PublicCards {
  teams: Record<TeamNumber, 'yellow'>;
  alliances: Record<string, 'yellow'>;
}

/** `pack.cards` of score.final and score.corrected: the cards on the results page. Warnings are never in it. */
export interface CommittedCard {
  cardId: string;
  side: string;
  team: TeamNumber | null;
  alliance: number | null;
  card: 'yellow' | 'red';
  second: boolean;
  /** A rule code or the head referee's own words. What anyone may read has the code only. */
  rule?: string;
}
