/** The match board and the Crew page: what they offer, what stays locked, and what they say about a stop. */
import { readFileSync } from 'node:fs';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { crewSetupProblems, initialState, startingCrew, startingRotation, type DeskInfo, type MatchRecord, type OpenArenaState } from '@openarena/domain';
import { CREW_EXAMPLES } from '../../../packages/domain/test/crew-examples.js';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { crewPresets, moveOrder, presetOf, scorersEach, withPreset, withScorers } from '../src/lib/crew.js';
import { MatchesPage } from '../src/pages/Matches.js';
import { SEND_BACK_SCORERS, crewCanPost, headRefereeLost, overAt, savedHere, sendBackText, sinceClock, waitTablets } from '../src/pages/allinone/board.js';
import { CardPanel, countMarks, Tiles, WaitingLine } from '../src/pages/allinone/MatchBoard.js';

const readPack = (id: string) => JSON.parse(readFileSync(new URL(`../../../packages/schemas/data/packs/${id}.json`, import.meta.url), 'utf8'));
const DESK = { session: { role: 'desk', roles: ['desk'], expiresAt: '2099-01-01T00:00:00.000Z' }, roles: [], screens: [] } as unknown as DeskInfo;
const record = (n: number, state: MatchRecord['state'], level: MatchRecord['match']['level'] = 'qualification'): MatchRecord => ({
  match: { matchKey: `m${n}`, level, number: n, fieldId: '1', scheduledStart: '2027-02-06T10:42:00.000-08:00', sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99902'] }] },
  state, isReplay: false, period: null, startedAt: ['scheduled', 'loaded'].includes(state) ? null : '2027-02-06T10:42:00.000-08:00',
});

function page(on: MatchRecord, next: MatchRecord, change: (s: OpenArenaState) => void = () => {}): string {
  const s = initialState();
  s.mode = { fieldMode: 'allInOne', fieldSystem: null, official: false, changedAt: null };
  s.event = { settings: { eventKey: 'demo', name: 'Demo', programId: 'frc', seasonPackId: 'x', timeZone: 'America/Los_Angeles', hostKind: 'teamHostedPractice', fields: [{ fieldId: '1', label: 'Field 1' }], scorerStations: [], tables: [] } } as never;
  s.matches = { byKey: { [on.match.matchKey]: on, [next.match.matchKey]: next }, order: [on.match.matchKey, next.match.matchKey], onField: { '1': on.match.matchKey } };
  if (on.state === 'committed') s.scoring.results[on.match.matchKey] = { matchKey: on.match.matchKey, sides: [{ id: 'red', teams: ['99901'], score: 5 }, { id: 'blue', teams: ['99902'], score: 3 }], result: { winner: 'red', tie: false } } as never;
  change(s);
  const value: DeskContextValue = { desk: DESK, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };
  return renderToString(<DeskContext.Provider value={value}><MatchesPage state={s} /></DeskContext.Provider>).replaceAll('<!-- -->', '');
}
const button = (html: string, text: string) => html.match(/<button[^>]*>(?:(?!<\/button>).)*<\/button>/gs)!.find((b) => b.replace(/<[^>]+>/g, '').trim() === text);

describe('the match board', () => {
  it('posts and loads the next match with one press in qualification, and takes two presses in playoffs', () => {
    const qual = page(record(1, 'committed'), record(2, 'scheduled'));
    expect(button(qual, 'Post and load Q2')).not.toContain('disabled');
    expect(button(qual, 'Post')).not.toContain('disabled');
    const playoff = page(record(1, 'committed', 'final'), record(2, 'scheduled', 'final'));
    expect(playoff).toContain('Two presses');
    expect(playoff).not.toContain('Post and load');
    expect(playoff.match(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Load F/s)).not.toBeNull();
  });

  it('shows no clock and no READY when no match waits', () => {
    const html = page(record(1, 'posted'), record(2, 'posted'), (s) => void (s.matches.onField = {}));
    expect(html).toContain('No match waits');
    expect(html).toContain('<b>-:--</b>');
    expect(html).not.toContain('>Ready<');
  });

  it('while the event is held: no start and no load, still a post, and the clock of the hold', () => {
    const hold = (s: OpenArenaState) => void (s.hold = { heldBy: 'headReferee', reason: 'question', at: new Date(Date.now() - 190_000).toISOString() });
    const loaded = page(record(1, 'loaded'), record(2, 'scheduled'), hold);
    expect(loaded).toContain('Held by HEAD REFEREE');
    expect(loaded).toContain('3:10');
    expect(button(loaded, 'Start Q1')).toContain('disabled');
    const post = page(record(1, 'committed'), record(2, 'scheduled'), hold);
    expect(button(post, 'Post Q1')).not.toContain('disabled');
    expect(post).not.toContain('Post and load');
    // A hold never hides a match that runs.
    expect(page({ ...record(1, 'running'), startedAt: new Date().toISOString() }, record(2, 'scheduled'), hold)).not.toContain('Held by');
  });

  it('says who stopped a match, and that robots are not stopped until the drivers were told', () => {
    const stopped = { role: 'headReferee', device: 'HEAD REFEREE TABLET', at: '2027-02-06T10:43:00.000-08:00' };
    const html = page({ ...record(1, 'aborted'), stopped }, record(2, 'scheduled'));
    for (const t of ['Stopped by HEAD REFEREE', 'HEAD REFEREE TABLET', 'Robots are not stopped', 'Drivers told']) expect(html).toContain(t);
    const told = page({ ...record(1, 'aborted'), stopped: { ...stopped, driversTold: '2027-02-06T10:43:20.000-08:00' } }, record(2, 'scheduled'));
    expect(told).not.toContain('Robots are not stopped');
    // Robot control drives one robot at most, and the simulator none.
    expect(page({ ...record(1, 'aborted'), stopped }, record(2, 'scheduled'), (s) => void (s.robot.setting = { ...s.robot.setting, value: 'test', transport: 'sim' } as never))).toContain('Robots are not stopped');
  });

  it('names a match that waits for its replay as the next one', () => {
    const html = page(record(1, 'replayPending'), record(2, 'scheduled'));
    expect(html).toContain('Up next Q1');
    expect(html).not.toContain('Up next Q2');
  });

  it('locks CARD ANNOUNCED until the head referee sent it, and the post until it was read', () => {
    const { aCard, submitted } = CREW_EXAMPLES;
    const card = (crew: NonNullable<typeof aCard>['desk']) => renderToString(<CardPanel crew={crew} busy={false} onRead={() => {}} />);
    expect(card(aCard!.desk)).toContain('disabled=""');
    expect(card(submitted!.desk)).not.toContain('disabled=""');
    expect(card(submitted!.desk)).toContain('Red alliance, team 25502. Red card, second yellow. G417 Tip or tangle.');
    expect(crewCanPost(submitted!.desk)).toBe(false);
    expect(crewCanPost({ ...submitted!.desk, canPost: true })).toBe(true);
    expect(crewCanPost({ ...submitted!.desk, canPost: true, submit: { ...submitted!.desk.submit, state: 'changed' } })).toBe(false);
  });

  it('says what is saved when the head referee tablet is gone, only while its Submit is waited for', () => {
    const { desk } = CREW_EXAMPLES.aCard!;
    const lost = { ...desk, head: { ...desk.head, link: 'lost' as const } };
    expect(headRefereeLost(lost, 'underReview')).toBe(true);
    // After a restart of the core, a tablet that never came back.
    expect(headRefereeLost({ ...lost, head: { ...lost.head, link: 'never', lastSeenMsAgo: null } }, 'underReview')).toBe(true);
    expect(headRefereeLost({ ...lost, submit: { ...lost.submit, state: 'submitted' } }, 'underReview')).toBe(false);
    expect(headRefereeLost(lost, 'loaded')).toBe(false);
    expect(savedHere(lost)).toBe('3 fouls and 1 red card are saved here.');
    expect(savedHere({ ...lost, fouls: 1, cards: [] })).toBe('1 foul is saved here.');
  });

  it('offers NOT NOW only for a long wait, and never a clock beside a person', () => {
    const line = (tone: 'normal' | 'yellow', tell: boolean, code: 'count' | 'held' = 'count') => renderToString(<WaitingLine wait={{ code, text: 'BLUE SCORER TO SEND THE COUNT', more: 1, tone, since: '2027-02-06T10:43:00.000-08:00', tell }} now={Date.parse('2027-02-06T10:46:10.000-08:00')} />);
    expect(line('normal', false)).not.toContain('Not now');
    expect(line('yellow', true)).toContain('Not now');
    expect(line('yellow', true)).not.toContain('3:10');
    expect(line('yellow', false, 'held')).toContain('3:10');
  });

  it('works out the end of the match, and the words a scorer tablet gets back', () => {
    const pack = readPack('frc-2026-rebuilt');
    const start = Date.parse('2027-02-06T10:42:00.000-08:00');
    const full = overAt(pack, record(1, 'scoring'), start + 3_600_000)!;
    expect(full).toBeGreaterThan(start + 100_000);
    expect(overAt(pack, record(1, 'scoring'), start + 20_000)).toBe(start + 20_000);
    expect(overAt(pack, record(1, 'running'), start)).toBeNull();
    expect(sinceClock('2027-02-06T10:42:00.000-08:00', start + 3_850_000)).toBe('1:04:10');
    expect(SEND_BACK_SCORERS.map((c) => sendBackText(c, ' Blue tower '))).toEqual(['A number looks wrong.', 'Something is missing.', 'Blue tower']);
  });
});

describe('a second scorer for each alliance', () => {
  const pack = readPack('frc-2026-rebuilt');
  const fieldIds = ['1', '2'];
  const full = startingCrew('frc', pack, fieldIds);
  const two = { ...full, fields: withScorers(full.fields, 2) };

  it('gives each scorer a twin with the same boxes, and takes it away again', () => {
    expect(crewSetupProblems(two, { programId: 'frc', pack, sideIds: ['red', 'blue'], fieldIds })).toEqual([]);
    expect(two.fields.map((f) => f.scorers.map((s) => s.stationId))).toEqual([['redScorer', 'redScorer2', 'blueScorer', 'blueScorer2'], ['redScorer-2', 'redScorer2-2', 'blueScorer-2', 'blueScorer2-2']]);
    expect(two.fields[0]!.scorers[1]).toMatchObject({ label: 'RED SCORER 2', sides: full.fields[0]!.scorers[0]!.sides, boxes: full.fields[0]!.scorers[0]!.boxes });
    expect(withScorers(two.fields, 1)).toEqual(full.fields);
    expect(withScorers(two.fields, 2)).toEqual(two.fields);
    expect([scorersEach(full), scorersEach(two)]).toEqual([1, 2]);
  });

  it('stays through another crew size, and is no crew of its own', () => {
    const presets = crewPresets('frc', pack, ['red', 'blue'], fieldIds);
    expect(presetOf(two, presets)).toBe('6');
    const single = withPreset(two, presets.find((p) => p.id === '5')!);
    expect([presetOf(single, presets), scorersEach(single)]).toEqual(['5', null]);
    expect(crewSetupProblems(single, { programId: 'frc', pack, sideIds: ['red', 'blue'], fieldIds })).toEqual([]);
  });

  it('names the way the referees move', () => {
    const places = full.fields[0]!.places;
    expect(moveOrder(places, startingRotation('frc').direction)).toBe('RED NEAR, RED FAR, BLUE FAR, BLUE NEAR');
    expect(moveOrder(places, 'clockwise')).toBe('RED NEAR, BLUE NEAR, BLUE FAR, RED FAR');
  });
});

describe('the crews the Crew page offers', () => {
  const programs: Array<[string, string, string[]]> = [['frc', 'frc-2026-rebuilt', ['desk', '5', '6']], ['ftc', 'ftc-2026-27-biobuzz', ['desk', '4', '6']]];
  for (const [programId, packId, ids] of programs) {
    it(`offers only crews the core accepts, on two fields: ${programId}`, () => {
      const pack = readPack(packId);
      const fieldIds = ['1', '2'];
      const presets = crewPresets(programId, pack, ['red', 'blue'], fieldIds);
      expect(presets.map((p) => p.id)).toEqual(ids);
      const full = startingCrew(programId, pack, fieldIds);
      for (const p of presets) {
        const next = withPreset(full, p);
        expect(crewSetupProblems(next, { programId, pack, sideIds: ['red', 'blue'], fieldIds }), p.id).toEqual([]);
        expect(presetOf(next, presets)).toBe(p.id);
      }
      expect(presetOf({ fields: full.fields.map((f) => ({ ...f, places: f.places.map((x) => ({ ...x, label: `${x.label} X` })) })) }, presets)).toBeNull();
      // Back from desk only, the head referee is on a tablet again.
      expect(withPreset(withPreset(full, presets[0]!), presets[1]!).headReferee).toBe('tablet');
    });
  }
});

describe('a scorer tablet marked lost (L27)', () => {
  it('is not a green count', () => {
    const tablets = waitTablets([{ stationId: 'red', label: 'Red', side: 'red', here: false, lastSeenMsAgo: null }], [], ['red']);
    const html = renderToString(<Tiles tiles={[{ label: 'Counting', value: '1 of 1', ok: true, marks: countMarks(tablets, () => 'red') }]} />);
    expect(html).not.toContain('data-ok');
    expect(html).not.toContain('data-done');
    expect(html).toContain('RED: marked lost');
  });
});
