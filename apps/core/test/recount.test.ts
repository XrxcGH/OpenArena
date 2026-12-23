/**
 * When a scorer's value is newer than the head referee's own value. The rule
 * follows from the event log alone, in its order: these tests feed the events
 * straight to the state, with an FTC and an FRC season pack.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { AnyEnvelope } from '@openarena/event-log';
import { commitBlockers, defaultStations, initialState, mergeEntries, type EntryValue, type ScorerStationDefinition, type ScoringSlice } from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import { scoringSlice } from '../src/state/slices/scoring.js';

const readPack = (id: string) => JSON.parse(readFileSync(new URL(`../../../packages/schemas/data/packs/${id}.json`, import.meta.url), 'utf8')) as SeasonPack;

type Flat = Record<string, EntryValue>;

/** One match's scoring, told as events. */
function match(pack: SeasonPack, each: number, stations: ScorerStationDefinition[] = defaultStations(pack, ['red', 'blue'])) {
  const sides = ['red', 'blue'].map((id, s) => ({ id, teams: Array.from({ length: each }, (_, i) => String(99901 + i + s * each)) }));
  let slice: ScoringSlice = initialState().scoring;
  let n = 0;
  let referee: Flat = {};
  const put = (type: string, data: Record<string, unknown>) => {
    n += 1;
    slice = scoringSlice(slice, { id: `e${n}`, type, at: '2027-02-06T18:00:00.000Z', source: 'core', data: { matchKey: 'qm1', ...data } } as unknown as AnyEnvelope);
  };
  const entry = (stationId: string, flat: Flat, more: Record<string, unknown> = {}) => put('score.scorer.committed', { side: stationId, scorerRole: stationId, rev: n, pack: { stationId, device: 'tablet', seq: n, flat, enteredAt: '', ...more } });
  const m = {
    put,
    send: (stationId: string, flat: Flat, final = true) => entry(stationId, flat, final ? { final: true } : {}),
    /** The head referee, or the desk, sets values; null drops one. */
    set: (values: Record<string, EntryValue | null>, old = false) => {
      referee = Object.fromEntries(Object.entries({ ...referee, ...values }).filter(([, v]) => v !== null)) as Flat;
      entry('headReferee', referee, old ? {} : { set: Object.keys(values).filter((k) => values[k] !== null) });
    },
    back: () => put('score.review.decided', { decision: 'returned' }),
    lost: (stationId: string) => put('desk.score.stationLost', { stationId, reason: 'Battery died.' }),
    view: (closed = false) => mergeEntries(pack, sides, stations, slice.entries.qm1 ?? {}, slice.lost.qm1 ?? {}, closed),
    /** The open questions, as path and values. */
    asks: () => m.view().differences.filter((d) => !d.settled).map((d) => [d.path, ...d.values.map((v) => `${v.stationId} ${String(v.value)}`)].join(' | ')),
    state: () => slice,
  };
  return m;
}

const packs: Array<[string, number]> = [['demo-fictional-ftc', 2], ['ftc-2026-27-biobuzz', 2], ['frc-2026-rebuilt', 3]];

describe.each(packs)('a scorer value after the head referee set one: %s', (id, each) => {
  const pack = readPack(id);
  const field = pack.scoringSchema.fields.find((f) => f.scope === 'side' && f.kind === 'count' && f.entry !== 'headReferee')!;
  const foul = pack.scoringSchema.fields.find((f) => f.scope === 'side' && f.kind === 'count' && f.entry === 'headReferee')!;
  const P = `s.red.${field.id}`;
  const FOUL = `s.red.${foul.id}`;
  const all = (m: ReturnType<typeof match>, red: Flat) => {
    for (const s of defaultStations(pack, ['red', 'blue'])) m.send(s.stationId, s.stationId === 'red' ? red : {});
  };

  it('asks after a send back, also when the scorer sends the value from before again', () => {
    const m = match(pack, each);
    all(m, { [P]: 3 });
    m.set({ [P]: 4 });
    expect(m.asks()).toEqual([]);
    m.back();
    // Nothing sent yet: the old entry is no new count.
    expect(m.asks()).toEqual([]);
    all(m, { [P]: 3 });
    expect(m.asks()).toEqual([`${P} | headReferee 4 | red 3`]);
    expect(m.view().flat[P]).toBe(4);
    expect(commitBlockers(m.view())).toHaveLength(1);
    // Several send backs: it stays open until someone answers it.
    m.back();
    all(m, { [P]: 6 });
    expect(m.asks()).toEqual([`${P} | headReferee 4 | red 6`]);
    m.set({ [P]: 6 });
    expect(m.asks()).toEqual([]);
    m.back();
    all(m, { [P]: 6 });
    expect(m.asks()).toEqual([]);
  });

  it('asks when the head referee set the value after the send back, and the scorer then confirms the old one', () => {
    const m = match(pack, each);
    all(m, { [P]: 3 });
    m.back();
    m.set({ [P]: 4 });
    // The scorer has not counted again yet.
    expect(m.asks()).toEqual([]);
    m.set({ [FOUL]: 1 });
    all(m, { [P]: 3 });
    expect(m.asks()).toEqual([`${P} | headReferee 4 | red 3`]);
    expect(commitBlockers(m.view())).toHaveLength(1);
    // One tap answers it, and the same count sent again asks nothing.
    m.set({ [P]: 4 });
    m.send('red', { [P]: 3 });
    expect(m.asks()).toEqual([]);
  });

  it('asks when the head referee set the value over a count still under way, and the scorer then sends the old one as final', () => {
    const m = match(pack, each);
    all(m, { [P]: 3 });
    m.back();
    m.send('red', { [P]: 3 }, false);
    m.set({ [P]: 4 });
    // More taps are no answer yet: only Send final is.
    m.send('red', { [P]: 3 }, false);
    expect(m.asks()).toEqual([]);
    all(m, { [P]: 3 });
    expect(m.asks()).toEqual([`${P} | headReferee 4 | red 3`]);
    expect(commitBlockers(m.view())).toHaveLength(1);
    // Another send back does not answer it.
    m.back();
    expect(m.asks()).toEqual([`${P} | headReferee 4 | red 3`]);
    all(m, { [P]: 3 });
    m.set({ [P]: 4 });
    m.send('red', { [P]: 3 });
    expect(m.asks()).toEqual([]);
  });

  it('a value set after the recount wins, and a foul neither answers nor asks', () => {
    const m = match(pack, each);
    all(m, { [P]: 3 });
    m.set({ [P]: 4, [FOUL]: 1 });
    m.back();
    all(m, { [P]: 6 });
    m.set({ [FOUL]: 2 });
    expect(m.asks()).toHaveLength(1);
    m.set({ [P]: 4 });
    expect(m.asks()).toEqual([]);
    expect(commitBlockers(m.view())).toEqual([]);
    expect(m.view().refereeValues.map((x) => x.path)).toEqual([P]);
    m.set({ [P]: null });
    expect(m.view()).toMatchObject({ refereeValues: [], flat: { [P]: 6, [FOUL]: 2 } });
  });

  it('a value no scorer sent stays, until a scorer sends another', () => {
    const m = match(pack, each);
    all(m, {});
    m.set({ [P]: 4 });
    m.back();
    all(m, {});
    expect(m.asks()).toEqual([]);
    expect(m.view().refereeValues).toMatchObject([{ path: P, value: 4, said: [] }]);
    m.send('red', { [P]: 6 });
    expect(m.asks()).toEqual([`${P} | headReferee 4 | red 6`]);
  });

  it('asks when a station scored as zero comes back with a value', () => {
    const m = match(pack, each);
    for (const s of defaultStations(pack, ['red', 'blue'])) if (s.stationId !== 'red') m.send(s.stationId, {});
    m.lost('red');
    m.set(m.view().lostUnset[0]!.zeros);
    expect(commitBlockers(m.view())).toEqual([]);
    m.send('red', { [P]: 6 });
    expect(m.asks()).toEqual([`${P} | headReferee 0 | red 6`]);
  });

  it('opens a beta 8 log, which does not name the values each entry set', () => {
    const m = match(pack, each);
    all(m, { [P]: 3 });
    m.set({ [P]: 4 }, true);
    m.back();
    all(m, { [P]: 6 });
    m.set({ [FOUL]: 1 }, true);
    expect(m.asks()).toEqual([`${P} | headReferee 4 | red 6`]);
    // Committed there: its score stands, with nothing left to ask.
    expect(m.view(true)).toMatchObject({ differences: [], flat: { [P]: 4 } });
    m.set({ [P]: 5 }, true);
    expect(m.asks()).toEqual([]);
  });

  it('two stations that score the same value: one tap settles both, and a newer value from one asks again', () => {
    const red = defaultStations(pack, ['red', 'blue'])[0]!;
    const m = match(pack, each, [...defaultStations(pack, ['red', 'blue']), { ...red, stationId: 'red-b', label: 'Red second' }]);
    all(m, { [P]: 3 });
    m.send('red-b', { [P]: 5 });
    expect(m.asks()).toEqual([`${P} | red 3 | red-b 5`]);
    m.set({ [P]: 5 });
    expect(m.view().differences).toMatchObject([{ settled: true }]);
    m.send('red', { [P]: 4 }, false);
    expect(m.asks()).toEqual([`${P} | headReferee 5 | red 4 | red-b 5`]);
    m.send('red', { [P]: 5 });
    expect(m.view().differences).toEqual([]);
    // Dropped while they differ: the stations' own difference is back.
    m.send('red', { [P]: 3 });
    m.set({ [P]: null });
    expect(m.asks()).toEqual([`${P} | red 3 | red-b 5`]);
  });

  it('starts fresh in a replay', () => {
    const m = match(pack, each);
    all(m, { [P]: 3 });
    m.set({ [P]: 4 });
    m.back();
    m.put('match.loaded', { isReplay: true });
    all(m, { [P]: 6 });
    expect(m.asks()).toEqual([]);
    expect(m.view().flat[P]).toBe(6);
  });
});
