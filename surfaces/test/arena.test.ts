/**
 * The arena frame's shared views: the period rail, the stopped clock, the
 * center breakdown, the says-why line, status tags, review steps, queue
 * rows, rankings flags, and the renderers that draw them.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import demo from '@openarena/schemas/data/packs/demo-fictional-ftc.json';
import { clockView, type Timing } from '../shared/clock.js';
import { ICON_SHAPES, icon } from '../shared/icons.js';
import {
  breakdownView,
  deckRows,
  finalHeadline,
  halfWord,
  heldResult,
  lastResult,
  matchViewKind,
  nextForStation,
  nextPeriodLine,
  queueRows,
  railView,
  rankingsView,
  reviewSteps,
  saysFor,
  scoreView,
  sidePill,
  statusTag,
  type MatchResult,
} from '../shared/model.js';
import { ARENA_WORDS, LATE, REVIEW_STEPS, SAYS, byPoints, startsIn } from '../shared/says.js';
import { renderBreakdown, renderHalf, renderQueueRow, renderRail, renderRankTable, renderSaysWhy, renderSteps, renderTicker } from '../shared/views.js';
import { T0, iso, record, stateWith } from './fixtures.js';

const timing = { periods: demo.periods, clockAxis: demo.clockAxis } as unknown as Timing;
const start = T0 + 60 * 60_000;
const running = { state: 'running', startedAt: iso(start), period: 'auto' };

describe('the stopped clock', () => {
  it('shows the time left when this screen saw the stop, and no time when it did not', () => {
    const stopped = { ...running, state: 'aborted' };
    expect(clockView(timing, stopped, start + 90_000, start + 60_000)).toMatchObject({ phase: 'stopped', text: '1:38', periodId: 'teleop', periodLabel: 'TELEOP' });
    expect(clockView(timing, stopped, start + 90_000, start + 10_000)).toMatchObject({ phase: 'stopped', text: '2:20', periodId: 'auto' });
    expect(clockView(timing, stopped, start + 90_000)).toMatchObject({ phase: 'stopped', text: '' });
    expect(clockView(null, stopped, start + 90_000, start + 75_000)).toMatchObject({ phase: 'stopped', text: '1:15' });
  });
});

describe('the period rail', () => {
  it('has a segment per period as wide as its period, with the transition a gap with no word', () => {
    const rail = railView(timing, { state: 'loaded', startedAt: null }, start);
    expect(rail.segments.map((s) => [s.id, s.label, s.flex, s.gap, s.state])).toEqual([
      ['auto', 'AUTO', 30, false, 'next'],
      ['transition', '', 8, true, 'next'],
      ['teleop', 'TELEOP', 120, false, 'next'],
    ]);
    expect(rail.current).toBe(-1);
  });

  it('fills done periods, marks the current one, and puts the playhead in it', () => {
    const rail = railView(timing, running, start + 98_000);
    expect(rail.segments.map((s) => s.state)).toEqual(['done', 'done', 'now']);
    expect(rail.current).toBe(2);
    expect(rail.playhead).toBeCloseTo(0.5);
  });

  it('is full after the end and holds the stop where this screen saw it', () => {
    expect(railView(timing, { ...running, state: 'scoring' }, start + 200_000)).toMatchObject({ done: true, current: -1 });
    const stop = railView(timing, { ...running, state: 'aborted' }, start + 200_000, start + 15_000);
    expect(stop).toMatchObject({ stopped: true, current: 0, done: false });
    expect(stop.playhead).toBeCloseTo(0.5);
    expect(railView(timing, { ...running, state: 'aborted' }, start + 200_000).current).toBe(-1);
    expect(railView(null, running, start).segments).toEqual([]);
  });

  it('says what comes next under the clock, naming the period after a transition', () => {
    expect(nextPeriodLine(timing, running, start + 20_000)).toBe('TELEOP next');
    expect(nextPeriodLine(timing, running, start + 33_000)).toBe('TELEOP in 0:05');
    expect(nextPeriodLine(timing, running, start + 60_000)).toBe('');
    expect(nextPeriodLine(timing, { ...running, state: 'loaded' }, start)).toBe('');
  });
});

const result = (extra: Partial<MatchResult> = {}): MatchResult => ({
  matchKey: 'demo:qm1',
  official: true,
  source: 'openarena',
  sides: [
    { id: 'red', teams: ['99901', '99902'], score: 87, rankingPoints: { win: 2, bonus: 1 }, parts: [{ period: 'auto', points: 30 }, { period: 'teleop', points: 47 }, { period: 'penalty', points: 10 }] },
    { id: 'blue', teams: ['99903', '99904'], score: 64, rankingPoints: { win: 0, bonus: 1 }, parts: [{ period: 'auto', points: 20 }, { period: 'teleop', points: 44 }, { period: 'penalty', points: 0 }] },
  ],
  result: { winner: 'red', tie: false },
  ...extra,
});

describe('the center breakdown', () => {
  it('reads each period by its pack word, the penalty as plus, and rank points last', () => {
    const v = breakdownView(result(), timing);
    expect(v?.rows.map((r) => [r.label, r.values.red, r.values.blue, r.total])).toEqual([
      ['AUTO', '30', '20', false],
      ['TELEOP', '47', '44', false],
      [ARENA_WORDS.penalty, '+10', '+0', false],
      [ARENA_WORDS.rankPts, '3', '1', true],
    ]);
  });

  it('names a part by its score label when the pack has one, so all of teleop is not called by its first shift', () => {
    const shifts = { ...timing, periods: timing.periods.map((p) => (p.id === 'teleop' ? { ...p, label: 'TELEOP, transition shift', scoreLabel: 'TELEOP' } : p)) };
    expect(breakdownView(result(), shifts)?.rows.map((r) => r.label).slice(0, 2)).toEqual(['AUTO', 'TELEOP']);
  });

  it('is absent for a result with no parts, such as one copied from a field system', () => {
    expect(breakdownView(result({ sides: [{ id: 'red', teams: [], score: 1 }, { id: 'blue', teams: [], score: 0 }] }), timing)).toBeNull();
    expect(breakdownView(null, timing)).toBeNull();
    // Playoff matches earn no ranking points, whatever the log stored with the score.
    for (const level of ['playoff', 'final']) expect(breakdownView(result(), timing, level)!.rows.map((r) => r.label)).not.toContain(ARENA_WORDS.rankPts);
    expect(breakdownView(result(), timing, 'qualification')!.rows.map((r) => r.label)).toContain(ARENA_WORDS.rankPts);
  });
});

describe('the match view words', () => {
  it('names each kind of match view', () => {
    expect(matchViewKind(null)).toBe('standby');
    expect(matchViewKind(record(1, 'loaded', [], []))).toBe('setup');
    expect(matchViewKind(record(1, 'loaded', [], [], { isReplay: true }))).toBe('replay');
    expect(matchViewKind(record(1, 'running', [], []))).toBe('live');
    expect(matchViewKind(record(1, 'underReview', [], []))).toBe('review');
    expect(matchViewKind(record(1, 'aborted', [], []))).toBe('stopped');
    expect(matchViewKind(record(1, 'committed', [], []), { kind: 'unofficial', sides: [], label: '', plain: true })).toBe('review');
    expect(matchViewKind(record(1, 'posted', [], []), { kind: 'final', sides: [], label: '', plain: false })).toBe('final');
  });

  it('keeps a committed all-in-one match under review until the desk posts it, but not a practice match', () => {
    const final = { kind: 'final' as const, sides: [], label: '', plain: false };
    const committed = record(1, 'committed', [], []);
    expect(matchViewKind(committed, final, stateWith([committed]))).toBe('review');
    expect(matchViewKind(record(1, 'posted', [], []), final, stateWith([committed]))).toBe('final');
    const practice = record(1, 'committed', [], [], { match: { ...committed.match, matchKey: 'demo:p1', level: 'practice' } });
    expect(matchViewKind(practice, final, stateWith([practice]))).toBe('final');
    const linked = stateWith([committed], { mode: { fieldMode: 'linked', fieldSystem: 'FTC Live', official: false } });
    expect(matchViewKind(committed, final, linked)).toBe('final');
  });

  it('says why in one sentence and a reason, with an icon, and practice says it does not count', () => {
    expect(saysFor('stopped')).toEqual({ ...SAYS.aborted, icon: 'x' });
    expect(saysFor('review', { state: 'scoring' })).toEqual({ ...SAYS.scoring, icon: 'clock' });
    expect(saysFor('review')).toEqual({ ...SAYS.underReview, icon: 'clock' });
    // Committed and held for the post: the desk or the head referee committed it, so neither is named, and the line says the desk posts it.
    expect(saysFor('review', { state: 'committed' })).toEqual({ ...SAYS.committedHeld, icon: 'clock' });
    expect(SAYS.committedHeld).toEqual({ what: 'The score is committed.', todo: 'The final score shows when the desk posts it.' });
    expect(saysFor('review', { state: 'committed', practice: true })).toEqual({ ...SAYS.practiceScoring, icon: 'clock' });
    expect(saysFor('final', { practice: true })).toEqual({ ...SAYS.practiceFinal, icon: 'check' });
    expect(SAYS.replayPending).toEqual({ what: 'This match will be played again.', todo: 'The earlier result does not count.' });
    expect(SAYS.upNextEstimated.what).toBe('Times are estimates from the pace of play.');
  });

  it('tags the header with a word and an icon, STOP on Ember, practice on accent', () => {
    expect(statusTag('stopped')).toEqual({ word: 'Stopped', icon: 'x', tone: 'stop' });
    expect(statusTag('final')).toEqual({ word: 'Final', icon: 'check', tone: 'inv' });
    expect(statusTag('live', { practice: true })).toEqual({ word: ARENA_WORDS.practiceTag, icon: null, tone: 'fill' });
    expect(statusTag('standby')).toBeNull();
    // A match in review says which step it is at, like the says line and the review steps.
    expect(statusTag('review', { state: 'scoring' })).toEqual({ word: 'Scorers entering', icon: 'clock', tone: 'out' });
    expect(statusTag('review', { state: 'underReview' })?.word).toBe('Under review');
    expect(statusTag('review', { state: 'committed' })?.word).toBe('Committed');
  });

  it('walks the review steps', () => {
    expect(reviewSteps('scoring').map((s) => s.state)).toEqual(['now', 'next', 'next']);
    expect(reviewSteps('underReview').map((s) => s.state)).toEqual(['done', 'now', 'next']);
    expect(reviewSteps('committed').map((s) => s.state)).toEqual(['done', 'done', 'next']);
    expect(reviewSteps('posted').map((s) => s.state)).toEqual(['done', 'done', 'done']);
    // Each step reads its now words while current, and its done words once behind.
    expect(reviewSteps('scoring').map((s) => s.label)).toEqual(['Scorers are entering', 'Head referee is reviewing', 'Final score']);
    expect(reviewSteps('scoring')[0]).toEqual({ label: REVIEW_STEPS[0]!.now, state: 'now' });
    expect(reviewSteps('underReview').map((s) => s.label)).toEqual(['Scoring is closed', 'Head referee is reviewing', 'Final score']);
    expect(reviewSteps('committed').map((s) => s.label)).toEqual(['Scoring is closed', 'Score committed', 'Final score']);
  });

  it('builds the final headline from the result flag', () => {
    const r = record(1, 'committed', ['99901', '99902'], ['99903', '99904']);
    const state = stateWith([r], { results: { 'demo:qm1': result() } });
    const view = scoreView(state, r, {});
    expect(finalHeadline(view, result())).toEqual({ label: ARENA_WORDS.finalScore, headline: 'Red wins', line: byPoints(23) });
    expect(byPoints(1)).toBe('by 1 point');
  });

  it('names the alliance a disqualification gave the match to, on the halves, the headline, and the last result', () => {
    const r = record(1, 'posted', ['99901', '99902'], ['99903', '99904']);
    const dq = result({ outcome: { winner: 'blue', tie: false, reason: 'disqualification' } });
    const state = stateWith([r], { results: { 'demo:qm1': dq } });
    const view = scoreView(state, r, {});
    expect(view.sides.map((s) => s.word)).toEqual(['', 'Winner']);
    expect(finalHeadline(view, dq)).toEqual({ label: ARENA_WORDS.finalScore, headline: 'Blue wins', line: 'by disqualification' });
    expect(lastResult(state, '1').line).toBe('Last result: Qualification 1, Red 87, Blue 64, Blue wins by disqualification');
    const both = result({ outcome: { winner: null, tie: true, reason: 'disqualification' } });
    const tied = scoreView(stateWith([r], { results: { 'demo:qm1': both } }), r, {});
    expect(tied.sides.map((s) => s.word)).toEqual(['Tie', 'Tie']);
    expect(finalHeadline(tied, both)).toEqual({ label: ARENA_WORDS.finalScore, headline: ARENA_WORDS.tied, line: 'both sides disqualified' });
  });

  it('names the tiebreaker that decided a tied playoff match', () => {
    const r = record(1, 'posted', ['99901', '99902'], ['99903', '99904']);
    const won = result({ outcome: { winner: 'blue', tie: false, reason: 'tiebreak', criterion: 'major foul points' } });
    const state = stateWith([r], { results: { 'demo:qm1': won } });
    expect(finalHeadline(scoreView(state, r, {}), won)).toEqual({ label: ARENA_WORDS.finalScore, headline: 'Blue wins', line: 'on major foul points' });
    expect(lastResult(state, '1').line).toBe('Last result: Qualification 1, Red 87, Blue 64, Blue wins on major foul points');
  });

  it('says in how many minutes a match starts', () => {
    expect(startsIn('Estimate', 11)).toBe('Estimate \u00b7 in 11 min');
    expect(startsIn('Estimate', 0)).toBe('Estimate \u00b7 under 1 min');
    expect(startsIn(LATE, 0)).toBe(LATE);
    // Days ahead, minutes say nothing.
    expect(startsIn('Scheduled', 720)).toBe('Scheduled \u00b7 in 720 min');
    expect(startsIn('Scheduled', 64_865)).toBe('Scheduled');
  });
});

describe('scoreView plain', () => {
  it('is plain for an unofficial result, a stopped match, and a live score after the clock', () => {
    const live = { 'demo:qm1': [{ id: 'red', score: 10 }, { id: 'blue', score: 4 }] };
    const run = record(1, 'running', ['99901'], ['99903']);
    expect(scoreView(stateWith([run]), run, live).plain).toBe(false);
    const scoring = record(1, 'scoring', ['99901'], ['99903']);
    expect(scoreView(stateWith([scoring]), scoring, live).plain).toBe(true);
    const aborted = record(1, 'aborted', ['99901'], ['99903']);
    expect(scoreView(stateWith([aborted]), aborted, {}).plain).toBe(true);
    const committed = record(1, 'committed', ['99901', '99902'], ['99903', '99904']);
    expect(scoreView(stateWith([committed], { results: { 'demo:qm1': result({ official: false }) } }), committed, {}).plain).toBe(true);
    const final = scoreView(stateWith([committed], { results: { 'demo:qm1': result() } }), committed, {});
    expect(final.plain).toBe(false);
    expect(final.sides.map(halfWord)).toEqual(['winner', '']);
    expect(sidePill(final.sides[0]!)).toEqual({ word: 'Winner', icon: 'star' });
  });
});

describe('queue rows, the last result, and a station next', () => {
  const recs = [record(1, 'posted', ['99901', '99902'], ['99903', '99904']), record(2, 'scheduled', ['99905', '99906'], ['99907', '99908']), record(3, 'scheduled', ['99901', '99903'], ['99902', '99904']), record(4, 'scheduled', ['99905', '99907'], ['99906', '99908'])];
  const state = stateWith(recs, { results: { 'demo:qm1': { ...result(), committedAt: iso(T0 + 5 * 60_000) } } });

  it('lists On deck then Then rows, skipping the match on the halves', () => {
    const rows = queueRows(state, T0, { skip: 'demo:qm2' });
    expect(rows.map((r) => [r.word, r.record.match.number])).toEqual([
      [ARENA_WORDS.onDeck, 3],
      [ARENA_WORDS.then, 4],
    ]);
  });

  it('reads the newest official result on the field', () => {
    expect(lastResult(state, '1').line).toBe('Last result: Qualification 1, Red 87, Blue 64');
    expect(lastResult(stateWith(recs), '1').line).toBe('');
  });

  it('keeps the match posted last when an earlier match is corrected', () => {
    const after = iso(T0 + 90 * 60_000);
    const posted = (n: number) => ({ ...record(n, 'posted', ['99901', '99902'], ['99903', '99904']), postedAt: iso(T0 + n * 10 * 60_000) });
    const results = (first: string) => ({ 'demo:qm1': { ...result(), committedAt: first }, 'demo:qm2': { ...result(), matchKey: 'demo:qm2', committedAt: iso(T0 + 20 * 60_000) } });
    for (const first of [iso(T0 + 10 * 60_000), after]) expect(lastResult(stateWith([posted(1), posted(2)], { results: results(first) }), '1').line).toContain('Qualification 2');
  });

  it('goes by the order of the posts, not by a clock turned back an hour', () => {
    const posted = (n: number, at: number) => ({ ...record(n, 'posted', ['99901', '99902'], ['99903', '99904']), postedAt: iso(at), postedSeq: n * 10 });
    const results = Object.fromEntries([1, 2, 3].map((n) => [`demo:qm${n}`, { ...result(), matchKey: `demo:qm${n}` }]));
    const at = { 1: T0, 2: T0 + 600_000, 3: T0 - 3_600_000 };
    const s = stateWith([posted(1, at[1]), posted(2, at[2]), posted(3, at[3])], { results });
    expect(lastResult(s, '1').line).toContain('Qualification 3');
    const times = { 'demo:qm1': at[1], 'demo:qm2': at[2], 'demo:qm3': at[3] };
    expect(heldResult(s, times, at[3] + 1000, 30_000, null)?.match.number).toBe(3);
    // Once the clock is back at the time of an older post, that one does not come up again.
    expect(heldResult(s, times, at[2] + 1000, 30_000, null)).toBeNull();
  });

  it('finds who plays next at a station', () => {
    expect(nextForStation(state, T0, 'blue2', '1')).toMatchObject({ team: '99908', station: 'Blue 2' });
  });

  it('flags the top three and the teams that just played on the rankings', () => {
    const rows = ['99901', '99902', '99903', '99904'].map((team, i) => ({ rank: i + 1, team, rankingScore: 2, wins: 1, losses: 0, ties: 0, matchesCounted: 1 }));
    const v = rankingsView({ ...state, rankings: { standings: { rows, asOfMatch: 'demo:qm1' } as never } });
    expect(v?.rows.map((r) => [r.top, r.played])).toEqual([
      [true, true],
      [true, true],
      [true, true],
      [false, true],
    ]);
  });

  it('marks the first upcoming match on deck in the pit deck', () => {
    expect(deckRows(state, T0, '1').filter((r) => r.onDeck).map((r) => r.record.match.number)).toEqual([2]);
  });
});

// A small fake DOM: enough for h(), dataset, and SVG icons.
class FakeEl {
  tagName: string;
  ns: string | null;
  attrs: Record<string, string> = {};
  children: FakeEl[] = [];
  text = '';
  style: Record<string, string> = {};
  hidden = false;
  dataset: Record<string, string>;
  classList = {
    add: (c: string) => this.setAttribute('class', [...new Set([...(this.attrs.class ?? '').split(' ').filter(Boolean), c])].join(' ')),
    toggle: (c: string, on: boolean) => {
      const set = new Set((this.attrs.class ?? '').split(' ').filter(Boolean));
      if (on) set.add(c);
      else set.delete(c);
      this.attrs.class = [...set].join(' ');
    },
  };
  constructor(tag: string, ns: string | null = null) {
    this.tagName = tag;
    this.ns = ns;
    const attrs = this.attrs;
    const name = (k: string) => `data-${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_t, k: string) => attrs[name(k)],
      set: (_t, k: string, v: string) => ((attrs[name(k)] = String(v)), true),
      deleteProperty: (_t, k: string) => (delete attrs[name(k)], true),
    });
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  getAttribute(k: string) {
    return this.attrs[k] ?? null;
  }
  toggleAttribute(k: string, on: boolean) {
    if (on) this.attrs[k] = '';
    else delete this.attrs[k];
  }
  hasAttribute(k: string) {
    return k in this.attrs;
  }
  append(...c: FakeEl[]) {
    this.children.push(...c);
  }
  replaceChildren(...c: FakeEl[]) {
    this.children = [...c];
  }
  querySelector(sel: string): FakeEl | null {
    const cls = sel.slice(1);
    for (const c of this.children) {
      if ((c.attrs.class ?? '').split(' ').includes(cls)) return c;
      const deep = c.querySelector(sel);
      if (deep) return deep;
    }
    return null;
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
}
const textNode = (t: string) => Object.assign(new FakeEl('#text'), { text: t });
const all = (el: FakeEl, cls: string): FakeEl[] => el.children.flatMap((c) => [...((c.attrs.class ?? '').split(' ').includes(cls) ? [c] : []), ...all(c, cls)]);

describe('the arena renderers', () => {
  beforeEach(() => {
    (globalThis as { document?: unknown }).document = {
      createElement: (t: string) => new FakeEl(t),
      createElementNS: (ns: string, t: string) => new FakeEl(t, ns),
      createTextNode: textNode,
    };
  });
  afterEach(() => {
    delete (globalThis as { document?: unknown }).document;
  });

  it('draws icons as hidden inline SVG in currentColor', () => {
    const svg = icon('check') as unknown as FakeEl;
    expect(svg.ns).toBe('http://www.w3.org/2000/svg');
    expect(svg.attrs).toMatchObject({ class: 'ic', 'aria-hidden': 'true', stroke: 'currentColor', viewBox: '0 0 24 24' });
    expect(Object.keys(ICON_SHAPES).sort()).toEqual(['arrow', 'bang', 'check', 'clock', 'dot', 'equal', 'lock', 'star', 'up', 'x']);
  });

  it('fills a half with the side word, the score, and position chips, marking winner and plain', () => {
    const el = new FakeEl('section');
    const side = { id: 'red', label: 'Red', teams: [{ number: '99901', name: 'Gearheads', surrogate: false }, { number: '99902', name: 'Bolt Brigade', surrogate: true }], score: 87, word: 'Winner' } as never;
    renderHalf(el as unknown as HTMLElement, side, { score: true, plain: false, pill: { word: 'Winner', icon: 'star' } });
    expect(el.attrs).toMatchObject({ 'data-side': 'red', 'data-teams': '2', 'data-word': 'winner', 'aria-label': 'Red' });
    expect(el.hasAttribute('data-plain')).toBe(false);
    expect(all(el, 'score')[0]?.textContent).toBe('87');
    expect(all(el, 'st').map((s) => s.attrs['aria-label'])).toEqual(['Red 1', 'Red 2']);
    expect(all(el, 'sur')).toHaveLength(1);
    renderHalf(el as unknown as HTMLElement, { ...(side as object), word: 'Leading' } as never, { score: true, plain: true });
    expect(el.attrs['data-word']).toBeUndefined();
    expect(el.hasAttribute('data-plain')).toBe(true);
  });

  it('draws the rail and moves only the fill on a tick', () => {
    const el = new FakeEl('div');
    renderRail(el as unknown as HTMLElement, railView(timing, running, start + 98_000));
    const segs = el.children;
    expect(segs.map((s) => s.style.flexGrow)).toEqual(['30', '8', '120']);
    expect(segs.map((s) => s.hasAttribute('data-gap'))).toEqual([false, true, false]);
    expect(segs[2]?.querySelector('.seg-f')?.style.width).toBe('50.00%');
    renderRail(el as unknown as HTMLElement, railView(timing, running, start + 158_000 - 30_000));
    expect(el.children[2]).toBe(segs[2]);
    expect(el.children[2]?.querySelector('.seg-f')?.style.width).toBe('75.00%');
  });

  it('writes the says-why row, the steps, and the breakdown as text', () => {
    const says = new FakeEl('div');
    renderSaysWhy(says as unknown as HTMLElement, saysFor('stopped'));
    expect(says.textContent).toBe(SAYS.aborted.what + SAYS.aborted.todo);
    const steps = new FakeEl('ol');
    renderSteps(steps as unknown as HTMLElement, reviewSteps('underReview'));
    expect(steps.children.map((li) => [li.hasAttribute('data-done'), li.hasAttribute('data-now')])).toEqual([
      [true, false],
      [false, true],
      [false, false],
    ]);
    const bk = new FakeEl('div');
    renderBreakdown(bk as unknown as HTMLElement, breakdownView(result(), timing), ['blue', 'red']);
    expect(bk.children.slice(0, 3).map((c) => c.textContent)).toEqual(['20', 'AUTO', '30']);
    renderBreakdown(bk as unknown as HTMLElement, null, ['red', 'blue']);
    expect(bk.hidden).toBe(true);
  });

  it('builds the ticker and queue rows with side markers, never inline color', () => {
    const recs = [record(2, 'scheduled', ['99905', '99906'], ['99907', '99908'])];
    const rows = queueRows(stateWith(recs), T0);
    const ticker = new FakeEl('div');
    renderTicker(ticker as unknown as HTMLElement, rows, () => '9:07');
    expect(ticker.textContent).toBe(`${ARENA_WORDS.upNext}Q29:0799905 9990699907 99908`);
    expect(all(ticker, 'sd').map((s) => s.attrs['data-side'])).toEqual(['red', 'blue']);
    const q = renderQueueRow(rows[0]!, [], () => '9:07') as unknown as FakeEl;
    expect(q.children.map((c) => c.attrs['data-side'] ?? c.attrs.class)).toEqual(['red', 'qc', 'blue']);
    expect(q.textContent).toBe(`Red9990599906${ARENA_WORDS.onDeck}Q29:079990799908Blue`);
  });

  it('flags the rankings rows', () => {
    const table = new FakeEl('table');
    renderRankTable(table as unknown as HTMLTableElement, [{ rank: 1, team: '99901', name: 'Gearheads', score: '2.00', record: '1-0-0', matchesCounted: 1, top: true, played: true }]);
    const tr = table.children[2]!.children[0]!;
    expect(tr.hasAttribute('data-played')).toBe(true);
    expect(tr.children[0]?.hasAttribute('data-top')).toBe(true);
  });
});
