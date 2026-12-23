/**
 * The head referee panel run as a page, over a small stand-in DOM: a dropped
 * request never leaves it blank, and what is marked for one match
 * (disqualifications, the committed line) never reaches another.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { El } from './el.js';

const side = (id: string, teams: string[]) => ({ id, teams });

/** What GET /api/review answers for one match in review. */
function review(n: number, red: string[] = ['99901', '99902'], patch: { state?: string; totals?: Record<string, number>; flat?: Record<string, number> } = {}) {
  const matchKey = `demo:qm${n}`;
  const state = patch.state ?? 'underReview';
  const match = { matchKey, level: 'qualification', number: n, fieldId: '1', scheduledStart: '', sides: [side('red', red), side('blue', ['99903', '99904'])] };
  return {
    ok: true,
    matchKey,
    candidates: [{ matchKey, state, title: `Qualification ${n}` }],
    view: {
      record: { match, state },
      totals: patch.totals ?? { red: 87, blue: 64 },
      differences: [],
      missing: [],
      sentFinal: [],
      entries: {},
      lost: {},
      lostUnset: [],
      blockers: [],
      counts: { sentFinal: 0, stations: 0 },
      paths: {},
      flat: patch.flat ?? {},
      adjusted: [],
      parts: {},
      result: null,
      practice: false,
    },
    stations: [],
  };
}

const nothingWaiting = { ok: true, matchKey: null, candidates: [], view: null, stations: [], reviewWaiting: 'Waiting.' };

/** Runs referee.js against a core whose answer the test sets. */
async function panel(first: unknown) {
  vi.useFakeTimers();
  vi.resetModules();
  const page = new El('body');
  const ids = new Map<string, El>();
  for (const id of ['app', 'actions', 'hint', 'return', 'commit', 'tb-match', 'tb-field', 'tb-strip']) {
    const el = new El(id === 'return' || id === 'commit' ? 'button' : 'div');
    el.setAttribute('id', id);
    page.append(el);
    ids.set(id, el);
  }
  const core = { answer: first as unknown, down: false, commits: [] as Array<{ matchKey: string; dq: string[] }>, returns: [] as Array<{ matchKey: string; reason: string }>, refuse: null as null | { ok: false; says: string } };
  vi.stubGlobal('window', { addEventListener: () => undefined });
  vi.stubGlobal('document', {
    activeElement: null,
    body: page,
    addEventListener: () => undefined,
    createElement: (tag: string) => new El(tag.toUpperCase()),
    createElementNS: (_ns: string, tag: string) => new El(tag),
    getElementById: (id: string) => page.all().find((el) => el.getAttribute('id') === id) ?? null,
  });
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    if (core.down) throw new Error('offline');
    if (url === '/api/review/commit') core.commits.push(JSON.parse(init?.body ?? '{}'));
    if (url === '/api/review/return') core.returns.push(JSON.parse(init?.body ?? '{}'));
    const body = url.startsWith('/api/review') ? (init?.method === 'POST' ? (core.refuse ?? { ok: true }) : core.answer) : { pack: null, profile: null };
    const status = (body as { http?: number }).http ?? 200;
    return { ok: status < 400, status, json: async () => structuredClone(body) };
  });
  await import('../ref/referee.js');
  await vi.advanceTimersByTimeAsync(10);

  const app = ids.get('app')!;
  const poll = () => vi.advanceTimersByTimeAsync(1000);
  const press = async (label: string) => {
    const b = [...app.all(), ids.get('commit')!].find((el) => el.tagName.toUpperCase() === 'BUTTON' && el.textContent === label);
    expect(b, `a button that says ${label}`).toBeDefined();
    b!.click();
    await vi.advanceTimersByTimeAsync(10);
  };
  const disqualify = async (team: string) => {
    await press('Disqualify a team');
    await press(team);
    await press(`Disqualify ${team}`);
  };
  const commit = async () => {
    ids.get('commit')!.click();
    await vi.advanceTimersByTimeAsync(10);
    const sheet = app.textContent;
    await press('Commit score');
    return sheet;
  };
  const signIn = async () => {
    const form = app.all().find((el) => el.tagName === 'FORM');
    for (const fn of form!.listeners.get('submit') ?? []) fn({ preventDefault: () => undefined });
    await vi.advanceTimersByTimeAsync(10);
  };
  return { core, app, sendBack: ids.get('return')!, poll, press, disqualify, commit, signIn, text: () => app.textContent, field: () => ids.get('tb-field')!.textContent };
}

// The first import of the page and everything it uses is slow on a busy computer.
vi.setConfig({ testTimeout: 60_000 });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the head referee panel when the desk does not answer', () => {
  it('keeps the last review on screen with a band, and drops the band when the same answer comes back', async () => {
    const p = await panel(review(4));
    expect(p.text()).toContain('87');
    p.core.down = true;
    await p.poll();
    await p.poll();
    expect(p.text()).toContain('Reconnecting to the desk.');
    expect(p.text()).toContain('99901');
    expect(p.text().split('Reconnecting to the desk.')).toHaveLength(2);
    p.core.down = false;
    await p.poll();
    expect(p.text()).not.toContain('Reconnecting to the desk.');
    expect(p.text()).toContain('99901');
  });

  it('draws the panel again after a refused request, though nothing changed', async () => {
    const p = await panel(review(4));
    const good = p.core.answer;
    p.core.answer = { ok: false, says: 'The core is busy.' };
    await p.poll();
    expect(p.text()).toBe('The core is busy.');
    p.core.answer = good;
    await p.poll();
    expect(p.text()).toContain('99901');
  });
});

describe('the head referee panel after a sign-in', () => {
  it('draws the panel again, though nothing changed', async () => {
    const p = await panel(review(4));
    const good = p.core.answer;
    p.core.answer = { ok: false, http: 401 };
    await p.poll();
    p.core.answer = good;
    await p.signIn();
    await p.poll();
    expect(p.text()).toContain('99901');
  });
});

describe('a send back on the head referee panel', () => {
  const reason = (p: Awaited<ReturnType<typeof panel>>) => p.app.all().find((el) => el.getAttribute('id') === 'return-reason')!;
  it('keeps the typed reason when the desk refuses, and clears it once the match goes back', async () => {
    const p = await panel(review(4, undefined, { state: 'scoring' }));
    p.core.refuse = { ok: false, says: 'The desk is busy.' };
    p.sendBack.click();
    reason(p).value = 'Recount Red gears.';
    for (const fn of reason(p).listeners.get('input') ?? []) fn({});
    await p.press('Send back');
    expect(p.text()).toContain('The desk is busy.');
    p.sendBack.click();
    expect(reason(p).value).toBe('Recount Red gears.');
    p.core.refuse = null;
    await p.press('Send back');
    expect(p.core.returns.at(-1)).toEqual({ matchKey: 'demo:qm4', reason: 'Recount Red gears.' });
    p.sendBack.click();
    expect(reason(p).value).toBe('');
  });
});

describe('what the head referee panel keeps from the last match', () => {
  it('clears a send-back reason typed for another match', async () => {
    const p = await panel(review(4));
    p.sendBack.click();
    const box = () => p.app.all().find((el) => el.getAttribute('id') === 'return-reason')!;
    box().value = 'Recount Blue gears.';
    for (const fn of box().listeners.get('input') ?? []) fn({});
    await p.press('Go back');
    p.core.answer = review(5);
    await p.poll();
    p.sendBack.click();
    expect(box().value).toBe('');
  });

  it('drops the committed line once the next match is loaded', async () => {
    const actual = await vi.importActual<typeof import('../shared/tablet.js')>('../shared/tablet.js');
    const fields = { 1: 'demo:qm4' as string | null };
    vi.doMock('../shared/tablet.js', () => ({ ...actual, tabletState: () => ({ event: { fields: [] }, matches: { byKey: {}, onField: { ...fields } } }) }));
    const p = await panel(review(4));
    await p.commit();
    p.core.answer = nothingWaiting;
    fields[1] = null;
    await p.poll();
    expect(p.text()).toContain('Committed.');
    fields[1] = 'demo:qm5';
    await p.poll();
    expect(p.text()).not.toContain('Committed.');
    vi.doUnmock('../shared/tablet.js');
  });
});

describe('the head referee panel after a restore', () => {
  it('names the next match, never its key', async () => {
    const p = await panel({ ...nothingWaiting, restoredAwaitingConfirm: true, nextUnplayed: 'sf2m1', nextUnplayedTitle: 'Playoff match 2' });
    expect(p.text()).toContain('Confirm the next match is Playoff match 2');
    expect(p.text()).not.toContain('sf2m1');
  });
});

describe('the head referee panel bar', () => {
  it("names the field by the event's label, never by its id", async () => {
    const actual = await vi.importActual<typeof import('../shared/tablet.js')>('../shared/tablet.js');
    vi.doMock('../shared/tablet.js', () => ({ ...actual, tabletState: () => ({ event: { fields: [{ fieldId: '1', label: 'North field' }] } }) }));
    const p = await panel(review(4));
    expect(p.field()).toBe('North field');
    vi.doUnmock('../shared/tablet.js');
  });
});

describe('a disqualification on the head referee panel', () => {
  it('survives polls and redraws of its own match, and goes with its commit', async () => {
    const p = await panel(review(4, ['99907', '99902']));
    await p.disqualify('99907');
    await p.poll();
    p.core.answer = review(4, ['99907', '99902'], { totals: { red: 90, blue: 64 }, flat: { 's.red.gears': 3 } });
    await p.poll();
    expect(p.text()).toContain('99907 disqualified');
    const sheet = await p.commit();
    expect(sheet).toContain('Disqualified: 99907');
    expect(p.core.commits).toEqual([{ matchKey: 'demo:qm4', dq: ['99907'] }]);
  });

  it('stays when the commit stopped before saving a score, so committing again sends it', async () => {
    const p = await panel(review(1));
    await p.disqualify('99901');
    const half = review(1, undefined, { state: 'committed' });
    p.core.answer = { ...half, candidates: [{ ...half.candidates[0], unfinished: true }], view: { ...half.view, unfinished: 'score' } };
    await p.poll();
    await p.commit();
    expect(p.core.commits.at(-1)).toMatchObject({ matchKey: 'demo:qm1', dq: ['99901'] });
  });

  it('never carries to the next match, even when the same team plays it', async () => {
    const p = await panel(review(4, ['99907', '99902']));
    await p.disqualify('99907');
    await p.commit();
    p.core.answer = nothingWaiting;
    await p.poll();
    p.core.answer = review(5, ['99907', '99908']);
    await p.poll();
    expect(p.text()).not.toContain('99907 disqualified');
    expect(await p.commit()).toContain('No team disqualified.');
    expect(p.core.commits.at(-1)).toEqual({ matchKey: 'demo:qm5', dq: [] });
  });

  it('stays with its own match when the panel moves to another one and back', async () => {
    const p = await panel(review(5));
    await p.disqualify('99901');
    // A match on another field comes first in the order, so the panel moves to it.
    const other = review(4);
    p.core.answer = { ...other, candidates: [...other.candidates, ...review(5).candidates] };
    await p.poll();
    expect(p.text()).not.toContain('99901 disqualified');
    p.core.answer = review(5);
    await p.poll();
    expect(p.text()).toContain('99901 disqualified');
  });

  it('does not come back when its match is played again', async () => {
    const p = await panel(review(4));
    await p.disqualify('99901');
    p.core.answer = nothingWaiting;
    await p.poll();
    p.core.answer = review(4);
    await p.poll();
    expect(p.text()).not.toContain('99901 disqualified');
  });

  it('drops a half-asked disqualification and the committed line when the next match shows', async () => {
    const p = await panel(review(4));
    await p.commit();
    expect(p.text()).toContain('Committed.');
    await p.press('Disqualify a team');
    await p.press('99901');
    p.core.answer = review(5, ['99901', '99908']);
    await p.poll();
    expect(p.text()).not.toContain('Committed.');
    expect(p.text()).not.toContain('Disqualify 99901?');
  });
});
