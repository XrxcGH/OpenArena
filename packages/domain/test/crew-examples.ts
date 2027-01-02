/**
 * One FRC match in each state, as every crew page receives it. The same JSON is in the crew contract, and page tests may
 * read it. Q14 is the second match since the last move, so the referees move after it.
 */
import type { CardView, CrewMatchView, DeskCrewView, FoulView, HeadJob, HeadRefereeView, NextPlaces, PersonView, PlaceView, RefereeView } from '../src/index.js';
import { crewRules } from '../src/index.js';
import { loadPack } from './data.js';

const START = '2026-12-27T10:40:00.000-08:00';
const at = (time: string) => `2026-12-27T${time}.000-08:00`;
const place = (placeId: string, label: string, refereeId: string): PlaceView => ({ placeId, label, refereeId, name: null });
const now: PlaceView[] = [place('blueNear', 'BLUE NEAR', 'ref1'), place('blueFar', 'BLUE FAR', 'ref2'), place('redFar', 'RED FAR', 'ref3'), place('redNear', 'RED NEAR', 'ref4')];
const moved: PlaceView[] = [place('blueNear', 'BLUE NEAR', 'ref4'), place('blueFar', 'BLUE FAR', 'ref1'), place('redFar', 'RED FAR', 'ref2'), place('redNear', 'RED NEAR', 'ref3')];
const next: NextPlaces = { inMatches: 1, places: moved };

const autoMajor: FoulView = { foulId: 'f-7Qm2xK4p', version: 1, side: 'red', kind: 'major', team: '25501', rule: null, points: 15, to: 'blue', placeId: 'redNear', place: 'RED NEAR', name: null, clock: '2:29', auto: true, removed: false, changedBy: null };
const blueMinor: FoulView = { foulId: 'f-b81LsW0c', version: 1, side: 'blue', kind: 'minor', team: null, rule: null, points: 5, to: 'red', placeId: 'blueFar', place: 'BLUE FAR', name: null, clock: '1:10', auto: false, removed: false, changedBy: null };
const headMajor: FoulView = { foulId: 'f-Zt5dN9ra', version: 1, side: 'red', kind: 'major', team: '25502', rule: { code: 'G417', label: 'Tip or tangle' }, points: 15, to: 'blue', placeId: 'headReferee', place: 'HEAD', name: null, clock: '0:36', auto: false, removed: false, changedBy: null };

const secondYellow: CardView = {
  cardId: 'c-93hTqE1v', version: 1, side: 'red', team: '25502', alliance: null, given: 'yellow', card: 'red', second: true,
  rule: { code: 'G417', label: 'Tip or tangle' }, clock: '0:36', noMajorFoul: false,
  aloud: 'Red alliance, team 25502. Red card, second yellow. G417 Tip or tangle.',
};

const match = (m: Pick<CrewMatchView, 'state'> & Partial<CrewMatchView>, red: number, blue: number): CrewMatchView => ({
  matchKey: 'demo:qm14', short: 'Q14', title: 'Qualification 14', level: 'qualification', fieldId: '1', startedAt: START,
  sides: [
    { id: 'red', label: 'Red', alliance: null, teams: ['25501', '25502', '25503'], sitsOut: [], yellow: ['25502'], allianceYellow: false, warned: [], score: red },
    { id: 'blue', label: 'Blue', alliance: null, teams: ['25511', '25512', '25513'], sitsOut: [], yellow: [], allianceYellow: false, warned: ['25513'], score: blue },
  ],
  points: { minor: 5, major: 15 }, stopped: null, ...m,
});

const head: HeadJob = { mode: 'tablet', holder: 'you', link: 'here', lastSeenMsAgo: 800 };
const deskHead: HeadJob = { ...head, holder: 'other' };
const person = (p: PlaceView, fouls: number, vote: PersonView['vote'], more: Partial<PersonView> = {}): PersonView => ({ ...p, vote, fouls, link: 'here', heardUntil: null, waitingSec: 0, canGoWithout: false, ...more });
const [blueNear, blueFar, redFar, redNear] = now as [PlaceView, PlaceView, PlaceView, PlaceView];
const rules = crewRules(loadPack('frc-2026-rebuilt'));

const referee = (v: Pick<RefereeView, 'match' | 'vote' | 'canVote' | 'submit'> & Partial<RefereeView>): RefereeView => ({
  ok: true, now: at('10:43:20'), foulRecord: 'full', you: { ...redNear, sides: ['red'], stationId: 'redNear', boxes: ['autoTower', 'towerLevel'] },
  next: { inMatches: 1, placeId: 'blueNear', label: 'BLUE NEAR' }, fouls: [autoMajor], count: null, rules, limits: { autoTower: 2 }, ...v,
});
const headView = (v: Pick<HeadRefereeView, 'match' | 'people' | 'fouls' | 'cards' | 'submit'>): HeadRefereeView => ({
  head, foulRecord: 'full', now, next, rotation: { qualification: 2, playoff: 2 }, tablets: { here: 7, of: 7 }, count: null, redFirst: null, rules, limits: { autoTower: 2 }, ...v,
});
const desk = (v: Pick<DeskCrewView, 'match' | 'submit' | 'fouls' | 'cards' | 'announce' | 'canPost' | 'waitingFor'> & Partial<DeskCrewView>): DeskCrewView => ({ head: deskHead, tablets: { here: 7, of: 7 }, next, ...v });
const quiet = { needed: false, done: false, lines: [] };
const toRead = { needed: true, done: false, lines: [secondYellow.aloud] };

const ready = [person(blueNear, 0, 'ready'), person(blueFar, 1, 'ready'), person(redFar, 0, 'talked'), person(redNear, 1, 'ready')];
const all = [headMajor, blueMinor, autoMajor];
const running = match({ state: 'running' }, 122, 135);
const over = match({ state: 'underReview' }, 142, 160);
const posted = match({ state: 'posted' }, 142, 160);
const waitingForHead = 'Waiting for the head referee to send Qualification 14.';

export const CREW_EXAMPLES: Record<string, { referee: RefereeView; headReferee: HeadRefereeView; desk: DeskCrewView }> = {
  duringTheMatch: {
    referee: referee({ now: at('10:42:00'), match: running, vote: 'waiting', canVote: false, submit: 'open' }),
    headReferee: headView({ match: running, people: now.map((p) => person(p, p === blueFar || p === redNear ? 1 : 0, 'waiting')), fouls: [blueMinor, autoMajor], cards: [], submit: { state: 'open', fingerprint: '5b0e9f27c1a4d836', at: null, blockers: [{ code: 'notOver', count: 1, says: 'REVIEW AFTER MATCH' }], sentBack: null } }),
    desk: desk({ match: running, submit: { state: 'open', fingerprint: null, at: null }, fouls: 2, cards: [], announce: quiet, canPost: false, waitingFor: 'Qualification 14 is not over yet.' }),
  },
  afterTheMatch: {
    referee: referee({ match: over, vote: 'waiting', canVote: true, submit: 'open' }),
    headReferee: headView({ match: over, people: now.map((p) => person(p, p === blueFar || p === redNear ? 1 : 0, 'waiting', { waitingSec: 9 })), fouls: all, cards: [], submit: { state: 'open', fingerprint: 'c27d41b09a6e35f8', at: null, blockers: [{ code: 'waiting', count: 4, says: '4 WAITING' }], sentBack: null } }),
    desk: desk({ match: over, submit: { state: 'open', fingerprint: null, at: null }, fouls: 3, cards: [], announce: quiet, canPost: false, waitingFor: waitingForHead }),
  },
  thumbsMixed: {
    referee: referee({ match: over, vote: 'ready', canVote: true, submit: 'open' }),
    headReferee: headView({
      match: over,
      people: [person(redFar, 0, 'talk'), person(blueNear, 0, 'waiting', { link: 'lost', heardUntil: '0:04', waitingSec: 18, canGoWithout: true }), person(blueFar, 1, 'ready'), person(redNear, 1, 'ready')],
      fouls: all, cards: [],
      submit: { state: 'open', fingerprint: 'c27d41b09a6e35f8', at: null, blockers: [{ code: 'talk', count: 1, says: '1 TO TALK' }, { code: 'noLink', count: 1, says: '1 NO LINK' }], sentBack: null },
    }),
    desk: desk({ match: over, tablets: { here: 6, of: 7 }, submit: { state: 'open', fingerprint: null, at: null }, fouls: 3, cards: [], announce: quiet, canPost: false, waitingFor: waitingForHead }),
  },
  aCard: {
    referee: referee({ match: over, vote: 'ready', canVote: true, submit: 'open' }),
    headReferee: headView({ match: over, people: ready, fouls: all, cards: [secondYellow], submit: { state: 'open', fingerprint: '80f3aa6d5c19e2b7', at: null, blockers: [], sentBack: null } }),
    desk: desk({ match: over, submit: { state: 'open', fingerprint: null, at: null }, fouls: 3, cards: [secondYellow], announce: toRead, canPost: false, waitingFor: waitingForHead }),
  },
  submitted: {
    referee: referee({ match: over, vote: 'ready', canVote: false, submit: 'submitted' }),
    headReferee: headView({ match: over, people: ready, fouls: all, cards: [secondYellow], submit: { state: 'submitted', fingerprint: '80f3aa6d5c19e2b7', at: at('10:43:31'), blockers: [], sentBack: null } }),
    desk: desk({ match: over, submit: { state: 'submitted', fingerprint: '80f3aa6d5c19e2b7', at: at('10:43:31') }, fouls: 3, cards: [secondYellow], announce: toRead, canPost: false, waitingFor: 'Read the card aloud first, then press CARD ANNOUNCED.' }),
  },
  sentBack: {
    referee: referee({ match: over, vote: 'ready', canVote: true, submit: 'sentBack' }),
    headReferee: headView({ match: over, people: ready, fouls: all, cards: [secondYellow], submit: { state: 'sentBack', fingerprint: '80f3aa6d5c19e2b7', at: at('10:44:02'), blockers: [], sentBack: { reason: 'card', text: null } } }),
    desk: desk({ match: over, submit: { state: 'sentBack', fingerprint: null, at: at('10:44:02') }, fouls: 3, cards: [secondYellow], announce: toRead, canPost: false, waitingFor: waitingForHead }),
  },
  posted: {
    referee: referee({ you: { ...moved[0]!, sides: ['blue'], stationId: 'blueNear', boxes: ['autoTower', 'towerLevel'] }, next: null, match: posted, vote: 'ready', canVote: false, submit: 'posted' }),
    headReferee: { ...headView({ match: posted, people: ready, fouls: all, cards: [secondYellow], submit: { state: 'posted', fingerprint: '80f3aa6d5c19e2b7', at: at('10:44:20'), blockers: [], sentBack: null } }), now: moved, next: { inMatches: 2, places: [place('blueNear', 'BLUE NEAR', 'ref3'), place('blueFar', 'BLUE FAR', 'ref4'), place('redFar', 'RED FAR', 'ref1'), place('redNear', 'RED NEAR', 'ref2')] } },
    desk: { ...desk({ match: posted, submit: { state: 'posted', fingerprint: '80f3aa6d5c19e2b7', at: at('10:44:20') }, fouls: 3, cards: [secondYellow], announce: { needed: true, done: true, lines: [secondYellow.aloud] }, canPost: false, waitingFor: null }), next: null },
  },
};
