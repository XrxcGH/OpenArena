/**
 * The tablets of a crew in each state they show, for tests in a real browser:
 * a small made-up desk that answers as the crew contract says, from the
 * contract's own examples. Team numbers come from the fixture range.
 */
import { readFileSync } from 'node:fs';
import { pathsForStation } from '@openarena/domain';
import { CREW_EXAMPLES } from '../../packages/domain/test/crew-examples.js';
import type { Shown } from './browser.js';
import { stateWith } from './fixtures.js';

const pack = (id: string) => JSON.parse(readFileSync(new URL(`../../packages/schemas/data/packs/${id}.json`, import.meta.url), 'utf8'));
export const FRC = pack('frc-2026-rebuilt');
export const FTC = pack('ftc-2026-27-biobuzz');

const KEY = 'demo:qm14';
const copy = <T,>(x: T): T => structuredClone(x);
type Any = Record<string, any>;

export interface Desk extends Shown {
  /** Everything a tablet posted, oldest first. */
  posts: Array<{ path: string; body: any }>;
  /** The next answers of a path, instead of 200. */
  refuse: Record<string, { status: number; body: unknown }>;
  down: boolean;
  /** The desk answered the emergency call. */
  answered: boolean;
  view: Any;
}

export interface Setup {
  pack?: any;
  /** Seconds since the start; null: not started. */
  at: number | null;
  state: string;
  /** The answer to a referee, or to the head referee. */
  referee?: Any;
  head?: Any;
  review?: Any;
  /** The scorer's station, or the climbs of a referee's place. */
  station?: { stationId: string; label: string; side: string; fields: string[]; sides?: string[] };
  flat?: Record<string, unknown>;
  match?: Any;
  live?: [number, number];
  /** Whose goal the core has as active first, and who said so. */
  goalFirst?: { side: string; by: string };
  entry?: Any;
  crew?: boolean;
  /** The answer of GET /api/review at an event without a crew. */
  plain?: Any;
  /** Whole answers by path, before every other rule. */
  answers?: Record<string, { status: number; body: unknown }>;
  /** The desk no longer lists the match for a scorer: it was stopped, or it is played again. */
  unlisted?: boolean;
}

export const seasonOf = (p: any) => ({
  pack: { packId: p.packId, gameName: p.gameName, fictional: false, periods: p.periods, goalShifts: p.goalShifts ?? null, clockAxis: p.clockAxis, sounds: p.sounds, stations: p.stations, scoringFields: p.scoringSchema.fields },
  profile: { programId: p.programId, displayName: 'Demo', sides: [{ id: 'red', label: 'Red' }, { id: 'blue', label: 'Blue' }] },
});

export function desk(o: Setup): Desk {
  const p = o.pack ?? FRC;
  const startedAt = o.at === null ? null : new Date(Date.now() - o.at * 1000).toISOString();
  const view = copy(o.referee ?? o.head ?? {}) as Any;
  if (view.match) Object.assign(view.match, { startedAt }, o.match);
  const sides = view.match?.sides ?? o.match?.sides ?? [{ id: 'red', teams: ['25501', '25502', '25503'].slice(0, p === FTC ? 2 : 3) }, { id: 'blue', teams: ['25511', '25512', '25513'].slice(0, p === FTC ? 2 : 3) }];
  if (o.head) view.rotation = { direction: 'clockwise', ...view.rotation };
  const level = view.match?.level ?? 'qualification';
  const match = { matchKey: KEY, level, number: 14, fieldId: '1', scheduledStart: '2026-12-27T10:40:00.000-08:00', sides: sides.map((s: Any) => ({ id: s.id, teams: s.teams })) };
  const st = o.station;
  const paths = st
    ? Object.fromEntries((st.sides ?? [st.side]).flatMap((s) => [...pathsForStation(p, { ...st, side: s }, match.sides)]).map(([k, i]: any) => [k, { label: i.label, kind: i.field.kind, min: i.field.min ?? null, max: i.field.max ?? null, choices: i.field.choices ?? null, side: i.side, entry: i.field.entry }]))
    : {};
  const entry: Any = { rev: 1, device: 'other', flat: o.flat ?? {}, enteredAt: '2026-12-27T18:40:00.000Z', ...o.entry };
  const posts: Desk['posts'] = [];
  const out: Desk = {
    posts,
    refuse: {},
    down: false,
    answered: false,
    view,
    state: stateWith([{ match, state: o.state, isReplay: false, period: null, startedAt, ...(o.goalFirst ? { goalFirst: o.goalFirst } : {}) } as any], {
      meta: { stream: 'openarena:demo', lastSeq: 10, eventKey: 'demo', program: p.programId },
      event: { name: 'Demo', seasonPackId: p.packId, fields: [{ fieldId: '1', label: 'Field 1' }] },
      ...(o.crew === false ? {} : { cards: {} }),
      ...(o.live ? { live: { [KEY]: [{ id: 'red', score: o.live[0] }, { id: 'blue', score: o.live[1] }] } } : {}),
    } as any),
    season: seasonOf(p),
    api(url, body) {
      if (out.down) return null;
      const path = url.split('?')[0]!;
      const ok = (more: Any = {}) => ({ status: 200, body: { ok: true, ...more } });
      const no = { status: 403, body: { ok: false, says: 'This device may not do that.' } };
      if (body !== null) {
        if (path !== '/api/score/presence') posts.push({ path, body });
        const r = out.refuse[path] ?? o.answers?.[path];
        if (r) return r;
        if (path === '/api/score/entry') {
          Object.assign(entry, { rev: entry.rev + 1, device: body.device, flat: body.values, final: body.final === true });
          return ok();
        }
        if (path === '/api/emergency/call') return ok({ callId: body.callId, answered: false });
        if (path === '/api/referee/vote' && o.referee) view.vote = body.vote;
        return ok({ version: 1 });
      }
      if (o.answers?.[path]) return o.answers[path]!;
      if (path === '/api/emergency/call') return ok({ callId: url.split('call=')[1], answered: out.answered });
      if (path === '/api/referee/context') return o.referee ? { status: 200, body: { ...view, now: new Date().toISOString() } } : no;
      if (path === '/api/score/context') return st ? ok({ packName: 'Demo', stations: [st], station: st, matches: view.match === null || o.unlisted ? [] : [{ ...match, state: o.state, paths, myEntry: entry, sentBack: o.entry?.sentBack ?? null, revs: {}, returns: 0 }], says: null, stationClaim: 'you', stationSays: null }) : no;
      if (path === '/api/crew') return o.head ? ok({ now: '', foulRecord: 'full', setup: { headReferee: 'tablet' }, pinSet: true, seats: [], referees: [], fields: [{ fieldId: '1', label: 'Field 1', now: view.now, next: view.next, rotation: view.rotation, closed: view.match?.state === 'running' ? 'Places change between matches.' : null, head: view.head }] }) : no;
      if (path === '/api/review' && o.plain) return ok(plainReview(p, match, o));
      if (path === '/api/review') return o.head ? ok({ mode: 'manual', candidates: [], matchKey: view.match?.matchKey ?? null, view: view.match ? reviewOf(p, match, o.review) : null, stations: o.review?.stations ?? stationsOf(p), crew: view }) : no;
      return no;
    },
  };
  // A match that is played again stays on its field until the desk unloads it.
  if (o.state === 'replayPending') (out.state as Any).matches.onField = { 1: KEY };
  return out;
}

const stationsOf = (p: any) => [{ stationId: 'redScorer', label: 'RED SCORER', side: 'red', lastSeenMsAgo: 500 }, { stationId: 'blueScorer', label: 'BLUE SCORER', side: 'blue', lastSeenMsAgo: 500 }].slice(0, p ? 2 : 0);
function reviewOf(p: any, match: Any, more: Any = {}) {
  const paths = Object.fromEntries([...pathsForStation(p, { stationId: 'headReferee', side: 'field', fields: [] }, match.sides)].map(([k, i]: any) => [k, { label: i.field.label, kind: i.field.kind, min: i.field.min ?? null, max: i.field.max ?? null, choices: i.field.choices ?? null, side: i.side, entry: i.field.entry, team: i.team }]));
  const flat = Object.fromEntries(Object.entries(paths).map(([k, i]: any) => [k, i.kind === 'boolean' ? false : i.kind === 'choice' ? 'none' : 7 % ((i.max ?? 99) + 1)]));
  return { paths, flat, entries: {}, lost: {}, differences: [], missing: [], notFinal: [], sentFinal: ['redScorer', 'blueScorer'], lostUnset: [], adjusted: [], ...more };
}

/** The review as the panel of an event without a crew gets it. */
function plainReview(p: any, match: Any, o: Setup) {
  const at = '2026-12-27T18:43:00.000Z';
  const stations = ['red', 'blue'].map((id) => ({ stationId: id, side: id, label: `${id === 'red' ? 'Red' : 'Blue'} scorer`, lastSeenMsAgo: 500 }));
  const entries = Object.fromEntries(stations.map((s) => [s.stationId, { rev: 1, flat: {}, final: true, enteredAt: at }]));
  const view = {
    ...reviewOf(p, match), record: { match, state: o.state, startedAt: at }, totals: { red: 122, blue: 135 }, parts: { red: [], blue: [] }, entries, sentFinal: ['red', 'blue'], counts: { sentFinal: 2, stations: 2 },
    blockers: [], result: null, dqMarks: [], foulsChecked: null, refereeValues: [], zeroed: [], noShows: [], entered: stations.map((s) => ({ stationId: s.stationId, entered: 5, total: 5, untouched: [] })), ...o.plain,
  };
  return { mode: 'manual', candidates: [{ matchKey: KEY, state: o.state, title: 'Qualification 14' }], matchKey: KEY, view, stations };
}

// ---- the states

const ex = CREW_EXAMPLES as Record<string, { referee: Any; headReferee: Any }>;
const NEAR = { stationId: 'redNear', label: 'RED NEAR', side: 'red', fields: ['autoTower', 'towerLevel'] };
const climbs = { 'r.red.red1.autoTower': true, 'r.red.red1.towerLevel': 3, 'r.red.red2.towerLevel': 1 };
const foul = (i: number, more: Any = {}) => ({ ...ex.duringTheMatch!.referee.fouls[0], foulId: `f-many000${i}`, kind: i % 2 ? 'minor' : 'major', points: i % 2 ? 5 : 15, clock: `1:${10 + i}`, auto: false, ...more });
const scorer = (side: string, climb = false) => ({ stationId: `${side}Scorer`, label: `${side.toUpperCase()} SCORER`, side, fields: ['autoFuel', 'teleopFuel', ...(climb ? ['autoTower', 'towerLevel'] : [])] });
const ftcRed = { stationId: 'redScorer', label: 'RED SCORER', side: 'red', fields: [], sides: ['red', 'field'] };
const ftcFlat = { 's.red.autoTips': 2, 's.red.teleopTips': 9, 's.red.cellElements': 4, 's.red.gardenElements': 3, 'r.red.red1.teleopPark': true, 'f.flowerElements.0': 6, 'f.flowerOwner.0': 'red', 'f.flowerBottomNectar.0': 'blue', 'f.flowerElements.2': 11, 'f.flowerOwner.2': 'blue' };
const four = (m: Any, level = 'playoff') => ({ ...m, level, short: 'M9', title: 'Match 9', sides: m.sides.map((s: Any, i: number) => ({ ...s, alliance: i ? 5 : 4, teams: [...s.teams, i ? '25514' : '25504'], allianceYellow: i === 1 })) });
const ref = (name: string, more: Any = {}): Any => ({ ...copy(ex[name]!.referee), ...more });
const head = (name: string, more: Any = {}): Any => ({ ...copy(ex[name]!.headReferee), ...more });
const rulesFtc = [{ code: 'G419', label: 'Tip or tangle', fouls: ['major'], card: true, cardNeedsMajor: true }, { code: 'G420', label: 'Pinning', fouls: ['minor'], card: false }, { code: 'G201', label: 'Conduct', fouls: ['minor', 'major'], card: true }];
const twoRed = [ex.aCard!.headReferee.cards[0], { ...ex.aCard!.headReferee.cards[0], cardId: 'c-blue00001', side: 'blue', team: '25512', given: 'red', second: false, clock: '0:20' }];

/** A card of a whole alliance in playoffs, after a yellow one. */
const allianceCards = (sides: string[]) => sides.map((side, i) => ({ ...ex.aCard!.headReferee.cards[0], cardId: `c-all0000${i}`, side, team: null, alliance: i + 1, given: 'yellow', card: 'red', second: true, clock: `0:3${i}` }));
/** Four referees, and the first `n` still to come. */
const crowd = (n: number, more: Any = {}) => ['redNear', 'redFar', 'blueNear', 'blueFar'].map((placeId, i) => ({ placeId, label: placeId.replace(/(?=[A-Z])/, ' ').toUpperCase(), refereeId: `ref${i + 1}`, name: null, vote: i < n ? 'waiting' : 'ready', fouls: i, link: i % 2 ? 'here' : 'lost', heardUntil: null, waitingSec: i < n ? 34 : 0, canGoWithout: i < n, ...more }));
const stands = crowd(0).map(({ placeId, label, refereeId, name }) => ({ placeId, label, refereeId, name }));

/** An alliance of 4: three play, one sits out. */
const lineup = (m: Any) => ({ ...four(m), sides: m.sides.map((s: Any, i: number) => ({ ...s, alliance: i ? 5 : 4, sitsOut: [i ? '25514' : '25504'], allianceYellow: i === 1 })) });

export interface Scene {
  /** As the drawing it follows. */
  name: string;
  page: 'ref' | 'score';
  query?: string;
  make: () => Setup;
  /** Buttons to press, by their words, one after another. */
  tap?: string[];
  /** The link goes down after it was drawn. */
  down?: boolean;
}

export const SCENES: Scene[] = [
  { name: '01-scorer-frc', page: 'score', make: () => ({ at: 40, state: 'running', station: scorer('red', true), flat: { 's.red.autoFuel': 34, 's.red.teleopFuel': 118, ...climbs }, live: [122, 135] }), tap: ['RED'] },
  { name: '01-scorer-frc-crew', page: 'score', make: () => ({ at: 40, state: 'running', station: scorer('blue'), flat: { 's.blue.autoFuel': 34, 's.blue.teleopFuel': 118 }, live: [122, 135] }), tap: ['BLUE'] },
  { name: '01b-scorer-frc-hub-off', page: 'score', make: () => ({ at: 45, state: 'running', station: scorer('red', true), flat: { 's.red.teleopFuel': 118, ...climbs }, live: [122, 135] }), tap: ['BLUE'] },
  { name: '01c-scorer-frc-switch-hub', page: 'score', make: () => ({ at: 45, state: 'running', station: scorer('red', true), flat: { 's.red.teleopFuel': 118 }, live: [122, 135] }), tap: ['RED', 'SWITCH HUB'] },
  { name: '01d-scorer-frc-auto', page: 'score', make: () => ({ at: 8, state: 'running', station: scorer('red', true), flat: { 's.red.autoFuel': 12, 'r.red.red1.autoTower': true, 'r.red.red2.autoTower': true }, live: [42, 15] }) },
  { name: '01f-scorer-frc-type', page: 'score', make: () => ({ at: 150, state: 'running', station: scorer('red'), flat: { 's.red.teleopFuel': 118 }, live: [122, 135] }), tap: ['TYPE IT', '1', '2'] },
  { name: '01g-scorer-frc-after', page: 'score', make: () => ({ at: 180, state: 'scoring', station: scorer('red'), flat: { 's.red.teleopFuel': 118 }, live: [122, 135] }) },
  { name: '01h-scorer-sent', page: 'score', make: () => ({ at: 180, state: 'scoring', station: scorer('red'), flat: { 's.red.teleopFuel': 118 }, live: [122, 135], entry: { final: true } }) },
  { name: '01i-scorer-wait', page: 'score', make: () => ({ at: null, state: 'loaded', station: scorer('red') }) },
  { name: '02-scorer-ftc', page: 'score', make: () => ({ pack: FTC, at: 80, state: 'running', station: ftcRed, flat: ftcFlat, live: [88, 70] }) },
  { name: '02b-scorer-ftc-auto', page: 'score', make: () => ({ pack: FTC, at: 12, state: 'running', station: ftcRed, flat: { 's.red.autoTips': 2, 'r.red.red1.autoLeave': true }, live: [20, 15] }) },
  { name: '02c-scorer-ftc-flowers', page: 'score', make: () => ({ pack: FTC, at: 80, state: 'running', station: ftcRed, flat: ftcFlat, live: [88, 70] }), tap: ['FLOWERS'] },
  { name: '02d-scorer-ftc-end', page: 'score', make: () => ({ pack: FTC, at: 200, state: 'scoring', station: ftcRed, flat: ftcFlat, live: [88, 70] }) },
  { name: '02f-scorer-ftc-done-asks', page: 'score', make: () => ({ pack: FTC, at: 200, state: 'scoring', station: ftcRed, flat: ftcFlat, live: [88, 70] }), tap: ['DONE'] },
  { name: '03-referee-auto', page: 'ref', make: () => ({ at: 9, state: 'running', referee: ref('duringTheMatch'), station: NEAR, flat: climbs }) },
  { name: '03b-referee-auto-closing', page: 'ref', make: () => ({ at: 24, state: 'running', referee: ref('duringTheMatch'), station: NEAR, flat: climbs }) },
  { name: '04-referee-teleop', page: 'ref', make: () => ({ at: 90, state: 'running', referee: ref('duringTheMatch'), station: NEAR, flat: climbs }) },
  { name: '04a-referee-far', page: 'ref', make: () => ({ at: 90, state: 'running', referee: ref('duringTheMatch', { you: { placeId: 'blueFar', label: 'BLUE FAR', refereeId: 'ref2', name: null, sides: ['blue'], stationId: null, boxes: [] }, next: { inMatches: 2, placeId: 'redFar', label: 'RED FAR' }, fouls: [] }) }) },
  { name: '04c-referee-count-only', page: 'ref', make: () => ({ at: 90, state: 'running', referee: ref('duringTheMatch', { foulRecord: 'countOnly', fouls: [], count: { red: { minor: 2, major: 1 }, blue: { minor: 0, major: 0 } } }), station: NEAR, flat: climbs }) },
  { name: '04d-referee-place', page: 'ref', make: () => ({ at: null, state: 'loaded', referee: ref('duringTheMatch', { match: { ...ex.duringTheMatch!.referee.match, state: 'loaded' } }), station: NEAR }) },
  { name: '04e-referee-change-foul', page: 'ref', make: () => ({ at: 90, state: 'running', referee: ref('duringTheMatch'), station: NEAR, flat: climbs }), tap: ['+ RULE'] },
  { name: '05-referee-thumbs', page: 'ref', make: () => ({ at: 180, state: 'underReview', referee: ref('afterTheMatch'), station: NEAR, flat: climbs }) },
  { name: '05b-referee-talk-first', page: 'ref', make: () => ({ at: 180, state: 'underReview', referee: ref('afterTheMatch', { vote: 'talk' }), station: NEAR, flat: climbs }) },
  { name: '05c-referee-ready', page: 'ref', make: () => ({ at: 180, state: 'underReview', referee: ref('afterTheMatch', { vote: 'ready' }), station: NEAR, flat: climbs }) },
  { name: '05d-referee-thumbs-many', page: 'ref', make: () => ({ at: 180, state: 'underReview', referee: ref('afterTheMatch', { fouls: [1, 2, 3, 4, 5, 6].map((i) => foul(i)) }), station: NEAR, flat: climbs }) },
  { name: '05e-referee-ready-asks', page: 'ref', make: () => ({ at: 180, state: 'underReview', referee: ref('afterTheMatch', { fouls: [1, 2, 3, 4, 5, 6].map((i) => foul(i)) }), station: NEAR, flat: climbs }), tap: ['READY'] },
  { name: '05f-referee-count-only-thumbs', page: 'ref', make: () => ({ at: 180, state: 'underReview', referee: ref('afterTheMatch', { foulRecord: 'countOnly', fouls: [], count: { red: { minor: 2, major: 1 }, blue: { minor: 0, major: 0 } } }), station: NEAR, flat: climbs }) },
  { name: '06-head-match', page: 'ref', make: () => ({ at: 98, state: 'running', head: head('duringTheMatch'), live: [122, 135] }) },
  { name: '06e-head-goal-counted', page: 'ref', make: () => ({ at: 98, state: 'running', head: head('duringTheMatch'), live: [122, 135], goalFirst: { side: 'blue', by: 'count' } }) },
  { name: '06f-head-goal-first', page: 'ref', make: () => ({ at: 25, state: 'running', head: head('duringTheMatch'), live: [122, 135], goalFirst: { side: 'blue', by: 'count' } }) },
  { name: '06c-head-places', page: 'ref', make: () => ({ at: null, state: 'loaded', head: head('duringTheMatch', { match: { ...ex.duringTheMatch!.headReferee.match, state: 'loaded' } }) }), tap: ['PLACES'] },
  { name: '06d-head-between', page: 'ref', make: () => ({ at: null, state: 'scheduled', head: head('duringTheMatch', { match: null }) }) },
  { name: '07-head-review', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('thumbsMixed') }) },
  { name: '07b-head-ready', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('aCard', { cards: [] }) }) },
  { name: '07c-head-go-without', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('thumbsMixed') }), tap: ['GO WITHOUT'] },
  { name: '07d-head-scorer-lost', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('aCard', { cards: [], submit: { state: 'open', fingerprint: 'x', at: null, blockers: [{ code: 'toPick', count: 2, says: '2 TO PICK' }], sentBack: null } }), review: { sentFinal: ['redScorer'], lost: { blueScorer: { reason: 'x' } }, differences: [{ path: 'r.red.red2.towerLevel', label: 'x', settled: false, values: [{ stationId: 'redScorer', value: 2 }, { stationId: 'redNear', value: 1 }] }], lostUnset: [{ stationId: 'blueScorer', paths: ['s.blue.autoFuel', 's.blue.teleopFuel'], zeros: { 's.blue.autoFuel': 0, 's.blue.teleopFuel': 0 } }] } }) },
  { name: '07e-head-change-foul', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('aCard', { cards: [] }) }), tap: ['CHANGE'] },
  { name: '07f-head-count-only', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('aCard', { cards: [], foulRecord: 'countOnly', fouls: [], count: { total: { red: { minor: 2, major: 1 }, blue: { minor: 0, major: 0 } }, byPlace: {}, agrees: true } }) }) },
  { name: '07g-head-no-fouls', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('aCard', { cards: [], fouls: [] }) }) },
  { name: '07o-head-all-scores', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('aCard', { cards: [] }) }), tap: ['ALL SCORES'] },
  { name: '07p-head-many-fouls', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('aCard', { fouls: [1, 2, 3, 4, 5, 6, 7].map((i) => foul(i)) }) }) },
  { name: '08-head-card', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('aCard', { cards: [], fouls: [] }) }), tap: ['CARD', '25502', 'YELLOW', 'G417'] },
  { name: '08h-head-card-in-match', page: 'ref', make: () => ({ at: 98, state: 'running', head: head('duringTheMatch'), live: [122, 135] }), tap: ['CARD', '25511', 'RED', 'G211'] },
  { name: '08a-head-card-rule', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('aCard', { cards: [] }) }), tap: ['CARD', '25502', 'YELLOW'] },
  { name: '08b-head-card-playoffs', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('aCard', { cards: [], match: four(ex.aCard!.headReferee.match) }) }), tap: ['CARD', '25514', 'YELLOW', 'G417'] },
  { name: '08c-head-both-red', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('aCard', { cards: twoRed, redFirst: { first: 'red', record: 'red' } }) }) },
  { name: '08f-head-first-red', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('aCard', { cards: twoRed, redFirst: { first: 'red', record: 'same' } }) }), tap: ['CHANGE'] },
  { name: '08e-head-warning', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('aCard', { cards: [] }) }), tap: ['CARD', '25511', 'WARNING', 'G201'] },
  { name: '08g-head-take-back', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('aCard') }), tap: ['TAKE BACK', 'WRONG CARD'] },
  { name: '09-head-submitted', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('submitted') }) },
  { name: '09a-head-sent-back', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('sentBack') }) },
  { name: '09e-head-official', page: 'ref', make: () => ({ at: 180, state: 'posted', head: head('posted') }) },
  { name: '10-referee-no-link', page: 'ref', make: () => ({ at: 90, state: 'running', referee: ref('duringTheMatch'), station: NEAR, flat: climbs }), down: true, tap: ['MINOR'] },
  { name: '10b-head-no-link', page: 'ref', make: () => ({ at: 98, state: 'running', head: head('duringTheMatch'), live: [122, 135] }), down: true, tap: ['MAJOR'] },
  { name: '11-referee-stopped', page: 'ref', make: () => ({ at: 90, state: 'aborted', referee: ref('duringTheMatch', { match: { ...ex.duringTheMatch!.referee.match, state: 'aborted' } }), match: { stopped: { at: new Date(Date.now() - 5000).toISOString(), decided: null } }, station: NEAR, flat: climbs }) },
  { name: '11b-head-stopped', page: 'ref', make: () => ({ at: 98, state: 'aborted', head: head('duringTheMatch', { match: { ...ex.duringTheMatch!.headReferee.match, state: 'aborted' } }), match: { stopped: { at: new Date(Date.now() - 5000).toISOString(), decided: null } }, live: [122, 135] }) },
  { name: '11e-head-replay', page: 'ref', make: () => ({ at: 98, state: 'aborted', head: head('aCard', { match: { ...ex.duringTheMatch!.headReferee.match, state: 'aborted' } }), match: { stopped: { at: new Date(Date.now() - 5000).toISOString(), decided: null } }, live: [122, 135] }), tap: ['REPLAY...', 'ARENA FAULT'] },
  { name: '12-head-4-teams', page: 'ref', make: () => ({ at: 98, state: 'running', head: head('duringTheMatch', { match: four(ex.duringTheMatch!.headReferee.match), fouls: [] }), live: [122, 135] }) },
  { name: '12b-referee-4-teams', page: 'ref', make: () => ({ at: 98, state: 'running', referee: ref('duringTheMatch', { match: four(ex.duringTheMatch!.referee.match) }), station: NEAR, flat: climbs }) },
  { name: '12d-head-sits-out', page: 'ref', make: () => ({ at: 98, state: 'running', head: head('duringTheMatch', { match: lineup(ex.duringTheMatch!.headReferee.match), fouls: [] }), live: [122, 135] }) },
  { name: '12e-head-card-sits-out', page: 'ref', make: () => ({ at: 98, state: 'running', head: head('duringTheMatch', { match: lineup(ex.duringTheMatch!.headReferee.match), fouls: [] }), live: [122, 135] }), tap: ['CARD', '25514', 'RED', 'G211'] },
  { name: '12f-referee-place-sits-out', page: 'ref', make: () => ({ at: null, state: 'loaded', referee: ref('duringTheMatch', { match: { ...lineup(ex.duringTheMatch!.referee.match), state: 'loaded' } }), station: NEAR }) },
  { name: '12g-referee-thumbs-4-teams', page: 'ref', make: () => ({ at: 180, state: 'underReview', referee: ref('afterTheMatch', { match: four(ex.afterTheMatch!.referee.match) }), station: NEAR, flat: climbs }) },
  { name: '01j-scorer-stopped', page: 'score', make: () => ({ at: 60, state: 'aborted', station: scorer('red'), unlisted: true }) },
  { name: '01k-scorer-replay', page: 'score', make: () => ({ at: 60, state: 'replayPending', station: scorer('red'), unlisted: true }) },
  { name: '01l-scorer-no-match', page: 'score', make: () => ({ at: null, state: 'scheduled', station: scorer('red'), unlisted: true }) },
  { name: '01m-scorer-frc-4-teams', page: 'score', make: () => ({ at: 40, state: 'running', station: scorer('red', true), flat: { 's.red.teleopFuel': 118, ...climbs }, live: [122, 135], match: { sides: four(ex.aCard!.headReferee.match).sides } }), tap: ['RED'] },
  { name: '05g-referee-went-without', page: 'ref', make: () => ({ at: 180, state: 'underReview', referee: ref('afterTheMatch', { vote: 'without', next: { inMatches: 3, placeId: 'blueNear', label: 'BLUE NEAR' } }), station: NEAR, flat: climbs }) },
  { name: '05h-referee-with-the-desk', page: 'ref', make: () => ({ at: 180, state: 'underReview', referee: ref('afterTheMatch', { vote: 'ready', submit: 'submitted' }), station: NEAR, flat: climbs }) },
  { name: '05i-referee-change-after-submit', page: 'ref', make: () => ({ at: 180, state: 'underReview', referee: ref('afterTheMatch', { vote: 'ready', submit: 'submitted' }), station: NEAR, flat: climbs }), tap: ['CHANGE MY CALLS'] },
  { name: '07q-head-no-fouls-one-card', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('aCard', { cards: [twoRed[1]], fouls: [] }) }) },
  { name: '07r-head-no-fouls-two-cards', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('aCard', { cards: twoRed, fouls: [] }) }) },
  { name: '07s2-head-all-fouls-rules', page: 'ref', make: () => ({ at: 98, state: 'running', head: head('duringTheMatch', { fouls: [{ ...foul(0), auto: true, clock: '2:29', rule: { code: 'G417', label: 'Tip or tangle' } }, { ...foul(1), team: null, rule: { code: 'G419', label: 'Pin' } }] }), live: [122, 135] }), tap: ['SEE ALL'] },
  { name: '07s-head-all-fouls', page: 'ref', make: () => ({ at: 98, state: 'running', head: head('duringTheMatch', { cards: [{ ...twoRed[1], given: 'yellow', card: 'yellow', rule: { code: 'G211', label: 'Egregious' } }, twoRed[0]] }), live: [122, 135] }), tap: ['SEE ALL'] },
  { name: '07t-head-six-people', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('thumbsMixed', { now: stands, people: crowd(3) }), review: { sentFinal: ['redScorer'] } }) },
  { name: '07u-head-six-went-without', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('thumbsMixed', { now: stands, people: crowd(0, { vote: 'without', link: 'lost' }) }) }) },
  { name: '08i-head-playoff-cards', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('aCard', { cards: allianceCards(['red', 'blue']), redFirst: { first: 'red', record: 'red' }, match: { ...lineup(ex.aCard!.headReferee.match) } }) }) },
  { name: '08j-head-playoff-red-score', page: 'ref', make: () => ({ at: 180, state: 'underReview', head: head('aCard', { cards: allianceCards(['red']), match: { ...lineup(ex.aCard!.headReferee.match), sides: lineup(ex.aCard!.headReferee.match).sides.map((x: Any, i: number) => (i ? x : { ...x, score: 0, played: 142 })) } }) }) },
  { name: '12c-head-ftc', page: 'ref', make: () => ({ pack: FTC, at: 98, state: 'running', head: head('duringTheMatch', { match: { ...ex.duringTheMatch!.headReferee.match, sides: ex.duringTheMatch!.headReferee.match.sides.map((s: Any) => ({ ...s, teams: s.teams.slice(0, 2), yellow: [] })) }, rules: rulesFtc }), live: [122, 135] }) },
];

/** The box with the climbs after the match. Not in SCENES: READY and TALK FIRST still lie where its DONE was, which double-tap.test.ts would say. */
export const CLIMB_SCENES: Scene[] = [
  { name: '05j-referee-change-climbs', page: 'ref', make: () => ({ at: 180, state: 'underReview', referee: ref('afterTheMatch', { fouls: [] }), station: NEAR, flat: climbs }), tap: ['CHANGE'] },
  { name: '05k-referee-change-climbs-4-teams', page: 'ref', make: () => ({ at: 180, state: 'underReview', referee: ref('afterTheMatch', { fouls: [], match: four(ex.afterTheMatch!.referee.match) }), station: NEAR, flat: climbs }), tap: ['CHANGE'] },
];

const plain = (more: Any = {}, state = 'underReview'): Setup => ({ at: 180, state, crew: false, plain: more });
const setValue = (path: string, team: string) => ({ path, label: 'TOWER level', value: 2, said: [{ stationId: 'red', value: 1 }], team });
const list = (more: Partial<Setup> = {}): Setup => ({ at: 40, state: 'running', crew: false, station: { ...scorer('red', true), stationId: 'red', label: 'Red scorer' }, flat: { 's.red.teleopFuel': 118 }, ...more });
const refused = { status: 409, body: { ok: false, code: 'staleEntry', says: 'Another tablet changed these values. Check them.' } };
const jobs = (says: Any) => ({ '/api/crew': { status: 200, body: { ok: true, setup: { headReferee: 'tablet' }, pinSet: true, seats: [], referees: [], fields: [{ fieldId: '1', label: 'Field 1', now: [], next: null, head: { mode: 'tablet', holder: 'other' } }] } }, '/api/head-referee/claim': { status: 409, body: { ok: false, ...says } } });

/** The pages of an event without a crew, and the ones before the match pages. */
export const PLAIN_SCENES: Scene[] = [
  { name: '20-panel-review', page: 'ref', make: () => plain({ dqMarks: ['25501', '25512'], refereeValues: ['r.red.red1.towerLevel', 'r.red.red2.towerLevel', 'r.red.red3.towerLevel'].map((x, i) => setValue(x, `2550${i + 1}`)) }) },
  { name: '20a-panel-dq-pick', page: 'ref', make: () => plain(), tap: ['Disqualify a team'] },
  { name: '20b-panel-dq-asks', page: 'ref', make: () => plain(), tap: ['Disqualify a team', '25502'] },
  { name: '20c-panel-commit', page: 'ref', make: () => plain({ foulsChecked: { at: '2026-12-27T18:44:00.000Z', byRole: 'official' } }), tap: ['ommit'] },
  { name: '20d-panel-send-back', page: 'ref', make: () => plain(), tap: ['Send back to scorers'] },
  { name: '20e-panel-lost', page: 'ref', make: () => plain({ sentFinal: ['red'], counts: { sentFinal: 1, stations: 2 }, lost: { blue: 'gone' }, lostUnset: [{ stationId: 'blue', paths: ['s.blue.autoFuel'], zeros: { 's.blue.autoFuel': 0 } }], blockers: ['Set the lost values.'] }) },
  { name: '20f-panel-running', page: 'ref', make: () => plain({ sentFinal: [], counts: { sentFinal: 0, stations: 2 } }, 'running') },
  { name: '20g-panel-stopped', page: 'ref', make: () => ({ at: 60, state: 'aborted', crew: false, answers: { '/api/review': { status: 200, body: { ok: true, mode: 'manual', candidates: [{ matchKey: KEY, state: 'aborted', title: 'Qualification 14' }], matchKey: null, view: null, stations: [], reviewWaiting: 'It opens here when a match ends.' } } } }) },
  { name: '21-list-live', page: 'score', query: '&look=list&station=red', make: () => list() },
  { name: '21a-list-check', page: 'score', query: '&look=list&station=red', make: () => list({ at: 180, state: 'scoring' }) },
  { name: '21b-list-missing', page: 'score', query: '&look=list&station=red', make: () => list({ at: 180, state: 'scoring' }), tap: ['Send final'] },
  { name: '21c-list-refused', page: 'score', query: '&look=list&station=red', make: () => list({ answers: { '/api/score/entry': refused } }), tap: ['+'] },
  { name: '21d-list-refused-earlier', page: 'score', query: '&look=list&station=red', make: () => list({ answers: { '/api/score/entry': { ...refused, body: { ...refused.body, code: 'earlierRun' } } } }), tap: ['+'] },
  { name: '22-hand-refused', page: 'score', make: () => list({ crew: true, station: scorer('red', true), answers: { '/api/score/entry': refused } }), tap: ['+1', 'LOOK'] },
  { name: '23-head-start', page: 'ref', make: () => ({ at: null, state: 'scheduled', answers: jobs({ code: 'takeOver', says: 'Another device is the head referee.' }) }) },
  { name: '23-head-pin', page: 'ref', make: () => ({ at: null, state: 'scheduled', answers: jobs({ code: 'pinWrong', says: 'That PIN is not right.' }) }) },
  { name: '23a-head-take-over', page: 'ref', make: () => ({ at: null, state: 'scheduled', answers: jobs({ code: 'takeOver', says: 'Another device is the head referee.' }) }), tap: ['START'] },
  { name: '23b-pick-a-place', page: 'ref', make: () => ({ at: null, state: 'scheduled', answers: { '/api/referee/context': { status: 403, body: { ok: false, code: 'noPlace', says: 'Pick your place.', seats: [{ seatId: 'ref1', label: 'RED NEAR' }, { seatId: 'ref2', label: 'BLUE NEAR', free: false }] } } } }) },
];
