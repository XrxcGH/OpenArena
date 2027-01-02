import { describe, expect, it } from 'vitest';
import { CREW_REFUSALS, cardProblem, cardsNow, crewRefusal, crewRules, crewSetupProblems, foulProblem, movedPlaces, pathsForStation, placesProblem, rotationProblem, startPlaces, startingCrew, startingRotation, type CrewCard, type CrewSetup } from '../src/index.js';
import { CREW_EXAMPLES } from './crew-examples.js';
import { loadPack } from './data.js';

const PACKS = { frc: 'frc-2026-rebuilt', ftc: 'ftc-2026-27-biobuzz' } as const;
type Program = keyof typeof PACKS;
const check = (programId: Program, setup: unknown, fieldIds = ['1']) => crewSetupProblems(setup, { programId, pack: loadPack(PACKS[programId]), sideIds: ['red', 'blue'], fieldIds });
const crew = (programId: Program, fieldIds = ['1']): CrewSetup => startingCrew(programId, loadPack(PACKS[programId]), fieldIds);
const sides = [{ id: 'red', teams: ['25501', '25502'] }, { id: 'blue', teams: ['25511', '25512'] }];

describe('crew setup', () => {
  it('starts with four places and the head referee in FRC, and two referees and two scorers in FTC', () => {
    expect(crew('frc').fields[0]!.places.map((p) => p.label).sort()).toEqual(['BLUE FAR', 'BLUE NEAR', 'RED FAR', 'RED NEAR']);
    expect(crew('ftc').fields[0]!.places).toHaveLength(2);
    expect(crew('ftc').fields[0]!.scorers).toHaveLength(2);
    expect(startingRotation('frc')).toEqual({ qualification: 2, playoff: 2, direction: 'counterclockwise' });
    for (const p of ['frc', 'ftc'] as const) for (const fields of [['1'], ['1', '2']]) expect(check(p, crew(p, fields), fields)).toEqual([]);
  });

  it('takes a desk with no tablets, and refuses fewer places or scorers than the program needs', () => {
    const alone = { ...crew('frc'), headReferee: 'desk', fields: [{ fieldId: '1', referees: [], places: [], scorers: [] }] };
    expect(check('frc', alone)).toEqual([]);
    expect(check('frc', { ...alone, headReferee: 'tablet' })).toEqual(['With no tablets, the head referee is at the desk.']);
    const three = crew('frc');
    three.fields[0]!.places.pop();
    three.fields[0]!.referees.pop();
    expect(check('frc', three)).toContain('The places are BLUE NEAR, BLUE FAR, RED FAR, RED NEAR.');
    const one = crew('ftc');
    one.fields[0]!.scorers.pop();
    expect(check('ftc', one)).toContain('This program needs at least 2 scorers.');
  });

  it('refuses a box nobody scores, since it would count as zero', () => {
    for (const p of ['frc', 'ftc'] as const) {
      const c = crew(p);
      const box = c.fields[0]!.scorers[1]!.boxes.shift()!;
      expect(check(p, c)).toHaveLength(1);
      expect(check(p, c)[0]).toMatch(/^Nobody scores ".+" for blue\. Give it to a tablet\.$/);
      expect(loadPack(PACKS[p]).scoringSchema.fields.some((f) => f.id === box)).toBe(true);
    }
  });

  it('refuses an id used twice, and automatic counting', () => {
    const twice = crew('frc');
    twice.fields[0]!.scorers[0]!.stationId = 'redNear';
    expect(check('frc', twice)).toContain('"redNear" is used twice.');
    expect(check('frc', { ...crew('frc'), counting: 'automatic' })).toEqual(['No counter is set up, so counting is by hand.']);
    for (const junk of [null, 'x', { fields: 'x' }, { ...crew('frc'), fields: [{ fieldId: '1', places: [{}], scorers: [null] }] }]) expect(check('frc', junk).length).toBeGreaterThan(0);
  });

  it('never gives a referee the fouls as a scoring box', () => {
    for (const p of ['frc', 'ftc'] as const) {
      const pack = loadPack(PACKS[p]);
      for (const x of crew(p).fields[0]!.scorers) for (const side of x.sides) expect([...pathsForStation(pack, { stationId: x.stationId, side, fields: x.boxes }, sides).keys()].some((k) => /Fouls/.test(k))).toBe(false);
    }
  });
});

describe('places and rotation', () => {
  const field = crew('frc').fields[0]!;
  const good = { blueNear: 'ref1', blueFar: 'ref2', redFar: 'ref3', redNear: 'ref4' };
  it('names every place, each person once, and nobody missing where climbs are scored', () => {
    expect(placesProblem(field, good)).toBeNull();
    expect(placesProblem(field, { ...good, redFar: null })).toBeNull();
    expect(placesProblem(field, { ...good, redNear: null })).toBe('RED NEAR also scores. Put a referee there.');
    expect(placesProblem(field, { ...good, redFar: 'ref1' })).toBe('One referee cannot stand in two places.');
    expect(placesProblem(field, { ...good, redFar: 'ref9' })).toBe('That referee is not on the crew of this field.');
    const { redFar: _gone, ...three } = good;
    expect(placesProblem(field, three)).toBe('Name every place once.');
  });
  it('takes 0 to 20 matches', () => {
    expect(rotationProblem({ qualification: 2, playoff: 0 })).toBeNull();
    for (const bad of [-1, 1.5, 21, '2', undefined]) expect(rotationProblem({ qualification: bad, playoff: 2 })).toBe('Move after 1 to 20 matches, or 0 for never.');
  });
});

describe('fouls and cards', () => {
  const rules = crewRules(loadPack('frc-2026-rebuilt'));
  const foul = { foulId: 'f-12345678', side: 'red', kind: 'minor', team: null, rule: null };
  it('checks the side, the team, and the kind a rule allows', () => {
    expect(foulProblem(foul, sides, rules)).toBeNull();
    expect(foulProblem({ ...foul, team: '25501', rule: 'Own words' }, sides, rules)).toBeNull();
    expect(foulProblem({ ...foul, team: '25511' }, sides, rules)).toBe('Team 25511 is not on that side in this match.');
    expect(foulProblem({ ...foul, rule: 'G417' }, sides, rules)).toBe('G417 is always a major foul.');
    expect(foulProblem({ ...foul, rule: 'G417', kind: 'major' }, sides, rules)).toBeNull();
    for (const bad of [{ side: 'green' }, { kind: 'huge' }, { foulId: 'x' }]) expect(foulProblem({ ...foul, ...bad }, sides, rules)).toBe('That foul is not readable. Reload this page.');
    expect(foulProblem({ ...foul, rule: undefined }, sides, rules)).toBe('A rule is one line of at most 60 characters.');
  });
  it('gives a card to a team, or to the alliance in playoffs, and always with a rule', () => {
    const card = { cardId: 'c-12345678', side: 'red', team: '25501', card: 'yellow', rule: 'G417' };
    expect(cardProblem(card, sides, false)).toBeNull();
    expect(cardProblem({ ...card, team: null }, sides, false)).toBe('Pick the team first.');
    expect(cardProblem({ ...card, team: null }, sides, true)).toBeNull();
    expect(cardProblem(card, sides, true)).toBe('In playoffs the whole alliance gets the card.');
    expect(cardProblem({ ...card, rule: ' ' }, sides, false)).toBe('Pick the rule first.');
  });
});

describe('crew words', () => {
  it('fills in every name it has', () => {
    expect(crewRefusal('notSubmitted', { match: 'Qualification 14' })).toEqual({ status: 409, code: 'notSubmitted', says: 'Waiting for the head referee to send Qualification 14.' });
    for (const r of Object.values(CREW_REFUSALS)) expect(r.says).not.toMatch(/[\u2013\u2014]/);
  });
  it('has the same words on the examples as in the refusals', () => {
    expect(CREW_EXAMPLES.afterTheMatch!.desk.waitingFor).toBe(crewRefusal('notSubmitted', { match: 'Qualification 14' }).says);
    expect(CREW_EXAMPLES.submitted!.desk.waitingFor).toBe(crewRefusal('announceFirst').says);
    expect(CREW_EXAMPLES.duringTheMatch!.desk.waitingFor).toBe(crewRefusal('matchRuns', { match: 'Qualification 14' }).says);
  });
});

describe('moves and carried cards', () => {
  const field = crew('frc').fields[0]!;
  it('moves each referee to the next place, and keeps an empty place empty', () => {
    expect(movedPlaces(field, startPlaces(field))).toEqual({ blueNear: 'ref4', blueFar: 'ref1', redFar: 'ref2', redNear: 'ref3' });
    // The first direction is the owner's: red near, red far, blue far, blue near, and back to red near.
    let at = startPlaces(field);
    const from = at.redNear;
    const walk = Array.from({ length: 4 }, () => {
      at = movedPlaces(field, at, startingRotation('frc').direction);
      return Object.keys(at).find((p) => at[p] === from);
    });
    expect(walk).toEqual(['redFar', 'blueFar', 'blueNear', 'redNear']);
    // The other way around, back where they came from.
    expect(movedPlaces(field, movedPlaces(field, startPlaces(field)), 'counterclockwise')).toEqual(startPlaces(field));
    expect(rotationProblem({ qualification: 2, playoff: 2, direction: 'left' })).toBe('The referees move clockwise or counterclockwise.');
    // Three referees: the two places that also score climbs come first.
    const three = startPlaces({ ...field, referees: field.referees.slice(0, 3) });
    expect(three).toEqual({ blueNear: 'ref1', blueFar: 'ref3', redFar: null, redNear: 'ref2' });
    expect(movedPlaces(field, three)).toEqual({ blueNear: 'ref2', blueFar: 'ref1', redFar: null, redNear: 'ref3' });
  });

  it('turns a second yellow red in the same part of the event only, and not after the first was taken back', () => {
    const card = (order: number, matchKey: string, more: Partial<CrewCard> = {}): CrewCard => ({ cardId: `c${order}`, version: 1, matchKey, side: 'red', team: '25501', alliance: null, card: 'yellow', rule: 'G417', matchClock: 9, order, withdrawn: null, at: '', ...more });
    const now = (...cards: CrewCard[]) => cardsNow(Object.fromEntries(cards.map((c) => [c.cardId, c])), (k) => (k.startsWith('p') ? 'practice' : k.startsWith('f') ? 'final' : 'qualification')).map((c) => c.now);
    expect(now(card(2, 'q2'), card(1, 'q1'))).toEqual(['yellow', 'red']);
    expect(now(card(1, 'q1', { card: 'red' }), card(2, 'q2'))).toEqual(['red', 'red']);
    expect(now(card(1, 'q1', { card: 'warning' }), card(2, 'q2'))).toEqual(['warning', 'yellow']);
    expect(now(card(1, 'q1', { withdrawn: { reason: 'Wrong team', at: '' } }), card(2, 'q2'))).toEqual(['yellow']);
    expect(now(card(1, 'p1'), card(2, 'q1'), card(3, 'f1', { team: null, alliance: 2 }), card(4, 'f2', { team: null, alliance: 2 }))).toEqual(['yellow', 'yellow', 'yellow', 'red']);
    expect(now(card(1, 'q1'), card(2, 'q2', { team: '25502' }))).toEqual(['yellow', 'yellow']);
  });
});
