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
async function panel(first: unknown, season: unknown = { pack: null, profile: null }) {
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
  const core = { answer: first as unknown, season, down: false, /** Posts still to be taken with no answer. */ lost: 0, commits: [] as Array<{ matchKey: string; dq: string[] }>, posts: [] as Array<[string, any]>, marks: {} as Record<string, string[]>, returns: [] as Array<{ matchKey: string; reason: string }>, refuse: null as null | { ok: false; says: string; http?: number; code?: string }, /** The answer after a right code. */ signedIn: null as unknown };
  vi.stubGlobal('window', { addEventListener: () => undefined });
  let focused: El | null = null;
  vi.stubGlobal('document', {
    // A box that left the page has no focus.
    get active() {
      return focused;
    },
    set active(el: El | null) {
      focused = el;
    },
    get activeElement() {
      return focused && page.contains(focused) ? focused : null;
    },
    body: page,
    addEventListener: () => undefined,
    createElement: (tag: string) => new El(tag.toUpperCase()),
    createElementNS: (_ns: string, tag: string) => new El(tag),
    createTextNode: (text: string) => text,
    getElementById: (id: string) => page.all().find((el) => el.getAttribute('id') === id) ?? null,
  });
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    if (core.down) throw new Error('offline');
    if (url === '/api/review/commit') core.commits.push(JSON.parse(init?.body ?? '{}'));
    if (url === '/api/review/return') core.returns.push(JSON.parse(init?.body ?? '{}'));
    if (init?.method === 'POST') core.posts.push([url, JSON.parse(init.body ?? '{}')]);
    if (init?.method === 'POST' && core.lost > 0) {
      core.lost -= 1;
      throw new Error('no answer');
    }
    // As the core does: it keeps the marks by match, until a commit saves the score.
    if (url === '/api/review/disqualify' && !core.refuse) {
      const { matchKey, team, marked } = JSON.parse(init!.body!) as { matchKey: string; team: string; marked: boolean };
      core.marks[matchKey] = [...(core.marks[matchKey] ?? []).filter((t) => t !== team), ...(marked ? [team] : [])];
    }
    if (url === '/api/review/commit') delete core.marks[core.commits.at(-1)!.matchKey];
    // A function answers by address, as the core does for ?match=.
    const answer = typeof core.answer === 'function' ? (core.answer as (url: string) => unknown)(url) : core.answer;
    const shown = answer as { matchKey?: string | null; view?: Record<string, unknown> | null };
    if (shown.view && !shown.view.fixed) shown.view.dqMarks = core.marks[shown.matchKey!] ?? [];
    if (url === '/api/session/sign-in') {
      const right = JSON.parse(init!.body!).code !== 'wrong';
      if (right) core.answer = core.signedIn ?? core.answer;
      return { ok: right, status: right ? 200 : 403, json: async () => (right ? { ok: true } : { ok: false, says: 'That code is not right.' }) };
    }
    const body = url.startsWith('/api/review') ? (init?.method === 'POST' ? (core.refuse ?? { ok: true }) : answer) : core.season;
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
    await vi.advanceTimersByTimeAsync(600);
    await press(`Disqualify ${team}`);
  };
  const commit = async () => {
    ids.get('commit')!.click();
    await vi.advanceTimersByTimeAsync(10);
    const sheet = app.textContent;
    // The second half of a double tap does nothing.
    const before = core.commits.length;
    await press('Yes, commit it');
    expect(core.commits).toHaveLength(before);
    await vi.advanceTimersByTimeAsync(600);
    await press('Yes, commit it');
    return sheet;
  };
  const signIn = async () => {
    const form = app.all().find((el) => el.tagName === 'FORM');
    for (const fn of form!.listeners.get('submit') ?? []) fn({ preventDefault: () => undefined });
    await vi.advanceTimersByTimeAsync(10);
  };
  return { core, app, sendBack: ids.get('return')!, poll, press, disqualify, commit, signIn, text: () => app.textContent, field: () => ids.get('tb-field')!.textContent, match: () => ids.get('tb-match')!.textContent };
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
    await p.poll();
    await p.press('Yes, send it back');
    expect(p.text()).toContain('The desk is busy.');
    p.sendBack.click();
    expect(reason(p).value).toBe('Recount Red gears.');
    p.core.refuse = null;
    await p.poll();
    await p.press('Yes, send it back');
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
  it('says that a stopped match waits for the desk, never that no match waits', async () => {
    const p = await panel({ ...nothingWaiting, candidates: [{ matchKey: 'demo:qm5', state: 'aborted', title: 'Qualification 5' }] });
    expect(p.text()).toContain('Qualification 5 was stopped.');
    expect(p.text()).toContain('Tell the desk: replay it, score what was played, or unload it.');
    expect(p.text()).toContain('Choose a match');
    expect(p.text()).not.toContain('waiting for review');
  });

  it('names the next match, never its key', async () => {
    const p = await panel({ ...nothingWaiting, restoredAwaitingConfirm: true, nextUnplayed: 'sf2m1', nextUnplayedTitle: 'Playoff match 2' });
    expect(p.text()).toContain('Confirm the next match is Playoff match 2');
    expect(p.text()).not.toContain('sf2m1');
  });
});

describe('the head referee panel when the desk moves on', () => {
  /** Runs `body` with a public state the test can change. */
  const withState = async (pub: Record<string, unknown>, body: () => Promise<void>) => {
    const actual = await vi.importActual<typeof import('../shared/tablet.js')>('../shared/tablet.js');
    vi.doMock('../shared/tablet.js', () => ({ ...actual, tabletState: () => pub }));
    await body();
    vi.doUnmock('../shared/tablet.js');
  };

  it('takes the game of the event that is open now', async () => {
    const game = (packId: string, points: number) => ({ pack: { packId, periods: [], stations: [], scoringFields: [{ id: 'major', label: 'Major fouls', scope: 'side', kind: 'count', entry: 'headReferee', points, credit: { to: 'opponent' } }] }, profile: null });
    const pub = { meta: { eventKey: 'a' }, event: { seasonPackId: 'one', fields: [] } as Record<string, unknown> };
    await withState(pub, async () => {
      const fouls = review(1);
      Object.assign(fouls.view, { paths: { 's.red.major': { label: 'Major fouls', kind: 'count', side: 'red', entry: 'headReferee', min: 0, max: null } } });
      const p = await panel(fouls, game('one', 20));
      expect(p.text()).toContain('20 points');
      p.core.season = game('two', 15);
      Object.assign(pub, { meta: { eventKey: 'b' }, event: { seasonPackId: 'two', fields: [] } });
      await p.poll();
      expect(p.text()).toContain('15 points');
      expect(p.text()).not.toContain('20 points');
    });
  });

  it('drops a notice once the review has moved on, and not before', async () => {
    const p = await panel(review(4));
    p.sendBack.click();
    p.core.answer = review(4, undefined, { state: 'scoring' });
    await p.poll();
    await p.press('Yes, send it back');
    await p.poll();
    expect(p.text()).toContain('Sent back to the scorers.');
    const sent = review(4, undefined, { state: 'scoring' });
    Object.assign(sent.view, { counts: { sentFinal: 1, stations: 2 } });
    p.core.answer = sent;
    await p.poll();
    expect(p.text()).not.toContain('Sent back to the scorers.');
  });

  it('drops a notice of an event that is no longer open', async () => {
    const pub = { meta: { eventKey: 'a' }, event: { fields: [] } };
    await withState(pub, async () => {
      const p = await panel({ ...nothingWaiting, restoredAwaitingConfirm: true, nextUnplayed: 'qm2', nextUnplayedTitle: 'Qualification 2' });
      p.core.answer = nothingWaiting;
      await p.press('Confirm the next match is Qualification 2');
      await p.poll();
      expect(p.text()).toContain('Next match confirmed.');
      pub.meta = { eventKey: 'b' };
      await p.poll();
      expect(p.text()).not.toContain('Next match confirmed.');
    });
  });

  it('never calls a practice match the event record', async () => {
    const practice = review(4);
    Object.assign(practice.view, { practice: true });
    const p = await panel(practice);
    const sheet = await p.commit();
    expect(sheet).toContain('A practice match does not count.');
    expect(sheet).not.toContain("the event's record");
    expect(p.text()).toContain('Committed. Practice only, it does not count.');
    expect(p.text()).not.toContain('event record');
  });
});

describe('the head referee panel bar', () => {
  it('names the match in short on a phone, where the full name does not fit', async () => {
    expect((await panel(review(4))).match()).toBe('Qualification 4');
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(max-width: 700px)' }));
    expect((await panel(review(4))).match()).toBe('Q4');
  });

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
    expect(p.core.commits).toEqual([{ matchKey: 'demo:qm4', screen: 'headReferee', dq: ['99907'] }]);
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
    expect(p.core.commits.at(-1)).toEqual({ matchKey: 'demo:qm5', screen: 'headReferee', dq: [] });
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
    // The core clears the marks with the replay; the page keeps none of its own.
    p.core.marks = {};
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

describe('the marks and the fouls check the core keeps', () => {
  it('never disqualifies on the second half of a double tap', async () => {
    const p = await panel(review(4));
    await p.press('Disqualify a team');
    await p.press('99902');
    await p.press('Disqualify 99902');
    expect(p.core.posts.filter(([, b]) => b?.team === '99902')).toEqual([]);
    await p.poll();
    await p.press('Disqualify 99902');
    expect(p.core.posts.filter(([, b]) => b?.team === '99902')).toHaveLength(1);
  });

  it('keeps a sheet open on the second half of a double tap', async () => {
    const p = await panel(review(4));
    p.sendBack.click();
    await p.press('Go back');
    expect(p.text()).toContain('Yes, send it back');
    await p.poll();
    await p.press('Go back');
    expect(p.text()).not.toContain('Yes, send it back');
  });

  it('sends a mark to the core at once, and shows one the core already has after a reload', async () => {
    const p = await panel(review(4));
    await p.disqualify('99901');
    expect(p.core.posts.at(-1)).toEqual(['/api/review/disqualify', { matchKey: 'demo:qm4', team: '99901', marked: true }]);
    const again = await panel({ ...review(4), view: { ...review(4).view, fixed: true, dqMarks: ['99902'] } });
    expect(again.text()).toContain('99902 disqualified');
  });

  it('never shows a mark the core refused', async () => {
    const p = await panel(review(4));
    p.core.refuse = { ok: false, says: 'The desk is busy.' };
    await p.disqualify('99901');
    expect(p.text()).toContain('The desk is busy.');
    expect(p.text()).not.toContain('99901 disqualified');
  });

  it('closes the commit sheet when the marks change on another screen', async () => {
    const p = await panel(review(4));
    p.press('Commit score').catch(() => undefined);
    await p.poll();
    expect(p.text()).toContain('Commit Qualification 4?');
    p.core.marks['demo:qm4'] = ['99901'];
    await p.poll();
    expect(p.text()).toContain('The disqualified teams changed. Check them and commit again.');
    expect(p.text()).not.toContain('Commit Qualification 4?');
  });

  it('has a Fouls checked tap, then says when, with a way back', async () => {
    const p = await panel(review(4));
    expect(p.text()).toContain('Fouls are not checked yet.');
    await p.press('Fouls checked');
    expect(p.core.posts.at(-1)).toEqual(['/api/review/fouls-checked', { matchKey: 'demo:qm4', checked: true }]);
    const done = review(4);
    p.core.answer = { ...done, view: { ...done.view, foulsChecked: { byRole: 'official', at: '2027-02-06T18:41:07Z' } } };
    await p.poll();
    expect(p.text()).toMatch(/Fouls checked at .+\./);
    await p.press('Undo');
    expect(p.core.posts.at(-1)).toEqual(['/api/review/fouls-checked', { matchKey: 'demo:qm4', checked: false }]);
  });

  it('lists a no-show on the commit sheet, and never says that no team is disqualified', async () => {
    const a = review(4);
    const p = await panel({ ...a, view: { ...a.view, noShows: [{ side: 'red', team: '99901', counts: 'zero' }, { side: 'blue', team: '99903', counts: 'notCounted' }] } });
    expect(p.text()).toContain('99901 (no-show)');
    const sheet = await p.commit();
    expect(sheet).toContain('No-show: 99901. Saved as disqualified: 0 points and 0 ranking points for this match.');
    expect(sheet).toContain('No-show: 99903. This match does not count for that team.');
    expect(sheet).not.toContain('No team disqualified.');
  });
});

describe('a value the head referee set', () => {
  const GEARS = 's.red.autoGears';
  const recount = (open: boolean) => {
    const a = review(4);
    const values = [{ stationId: 'headReferee', value: 4 }, { stationId: 'red', value: 6 }];
    return {
      ...a,
      stations: [{ stationId: 'red', side: 'red', label: 'Red scorer', lastSeenMsAgo: 100 }],
      view: {
        ...a.view,
        flat: { [GEARS]: 4 },
        adjusted: [GEARS],
        paths: { [GEARS]: { label: 'Red: Gears', kind: 'count', side: 'red', entry: 'endOfMatch', min: 0, max: 60 } },
        entries: { headReferee: { rev: 1, flat: { [GEARS]: 4 } }, red: { rev: 2, final: true, enteredAt: '', flat: { [GEARS]: 6 } } },
        sentFinal: ['red'],
        counts: { sentFinal: 1, stations: 1 },
        refereeValues: [{ path: GEARS, label: 'Red: Gears', value: 4, said: [{ stationId: 'red', value: 6 }] }],
        differences: open ? [{ path: GEARS, label: 'Red: Gears', settled: false, values }] : [],
        blockers: open ? ['The head referee and a scorer differ.'] : [],
      },
    };
  };

  it('shows who set what after a recount, and one tap settles it with what the panel showed', async () => {
    const p = await panel(recount(true));
    expect(p.text()).toContain('One value differs between the head referee and Red scorer.');
    expect(p.text()).toContain('Head referee set 4 \u00b7 Red scorer says 6');
    await p.press('6');
    expect(p.core.posts.at(-1)).toEqual(['/api/review/adjust', { matchKey: 'demo:qm4', values: { [GEARS]: 6 }, saw: { [GEARS]: { red: 6 } }, reason: 'Settled a difference on Red: Gears: Head referee said 4, Red scorer said 6. Set to 6.' }]);
  });

  it('lists it on the panel and on the commit sheet, each with a way to drop it', async () => {
    const p = await panel(recount(false));
    expect(p.text()).toContain('The head referee set 1 value. Where a scorer sent another value, the score does not use it.');
    expect(p.text()).toContain('Head referee 4, Red scorer 6');
    const drop = ['/api/review/adjust', { matchKey: 'demo:qm4', values: { [GEARS]: null }, saw: { [GEARS]: { headReferee: 4, red: 6 } }, reason: "Dropped the head referee's value on Red: Gears, which was 4." }];
    await p.press('Drop');
    expect(p.core.posts.at(-1)).toEqual(drop);
    p.core.posts.length = 0;
    await p.press('Commit score');
    const sheet = p.app.all().find((el) => el.getAttribute('aria-labelledby') === 'commit-title')!;
    expect(sheet.textContent).toContain('Head referee 4, Red scorer 6');
    sheet.all().find((el) => el.textContent === 'Drop' && el.tagName.toUpperCase() === 'BUTTON')!.click();
    await vi.advanceTimersByTimeAsync(10);
    expect(p.core.posts.at(-1)).toEqual(drop);
  });

  it('says nothing of an unused value when the head referee chose the scorer\'s own', async () => {
    const a = recount(false);
    a.view.refereeValues[0]!.said[0]!.value = 4;
    const p = await panel(a);
    expect(p.text()).toContain('The head referee set 1 value. Press Drop');
    expect(p.text()).not.toContain('the score does not use it');
  });

  it('shows a lost station scored as zero as one row, on the panel and on the commit sheet, and drops it whole', async () => {
    const a = recount(false);
    const zeros = { 's.blue.autoGears': 0, 's.blue.teleopGears': 0 };
    const p = await panel({
      ...a,
      stations: [...a.stations, { stationId: 'blue', side: 'blue', label: 'Blue scorer', lastSeenMsAgo: null }],
      view: { ...a.view, lost: { blue: 'Battery died.' }, zeroed: [{ stationId: 'blue', values: zeros }], refereeValues: [...a.view.refereeValues, ...Object.keys(zeros).map((path) => ({ path, label: path, value: 0, said: [] }))] },
    });
    const drops = () => p.app.all().filter((el) => el.textContent === 'Drop' && el.tagName.toUpperCase() === 'BUTTON');
    expect(p.text()).toContain('The head referee set 3 values.');
    expect(p.text()).toContain('Blue scorer: 2 values scored as zero');
    expect(drops()).toHaveLength(2);
    drops()[1]!.click();
    await vi.advanceTimersByTimeAsync(10);
    expect(p.core.posts.at(-1)).toEqual(['/api/review/adjust', { matchKey: 'demo:qm4', values: { 's.blue.autoGears': null, 's.blue.teleopGears': null }, saw: { 's.blue.autoGears': { headReferee: 0 }, 's.blue.teleopGears': { headReferee: 0 } }, reason: 'Dropped the zeros for Blue scorer, which was marked lost.' }]);
    await p.press('Commit score');
    const sheet = p.app.all().find((el) => el.getAttribute('aria-labelledby') === 'commit-title')!;
    expect(sheet.textContent).toContain('Blue scorer: 2 values scored as zero');
  });

  it('closes the commit sheet when a recount comes in under it', async () => {
    const p = await panel(recount(false));
    await p.press('Commit score');
    expect(p.text()).toContain('Commit Qualification 4?');
    p.core.answer = recount(true);
    await p.poll();
    expect(p.text()).not.toContain('Commit Qualification 4?');
    expect(p.text()).toContain('One value differs');
  });

  it('sends with a staged value what the scorers had sent when it was typed, not what came in since', async () => {
    const p = await panel(recount(false));
    await p.press('Set a value');
    p.app.all().find((el) => (el.getAttribute('aria-label') ?? '').startsWith('One more:'))!.click();
    const later = recount(false);
    later.view.entries.red.flat = { [GEARS]: 7 };
    p.core.answer = later;
    await p.poll();
    expect(p.text()).toContain('Set by the head referee \u00b7 Red scorer 7 \u00b7 Not saved');
    await p.press('Save changes');
    expect(p.core.posts.at(-1)).toMatchObject(['/api/review/adjust', { values: { [GEARS]: 5 }, saw: { [GEARS]: { red: 6 } } }]);
  });

  it('saves on the second press once the panel has shown the newer value that refused the first, and keeps the reason', async () => {
    const p = await panel(recount(false));
    await p.press('Set a value');
    p.app.all().find((el) => (el.getAttribute('aria-label') ?? '').startsWith('One more:'))!.click();
    const why = p.app.all().find((el) => el.getAttribute('aria-label') === 'Reason for the change')! as unknown as { value: string; listeners: Map<string, Array<(e: unknown) => void>> };
    why.value = 'Counted it myself.';
    for (const fn of why.listeners.get('input') ?? []) fn({});
    const later = recount(false);
    later.view.entries.red.flat = { [GEARS]: 7 };
    p.core.answer = later;
    // Refused for another reason: what the panel had shown when it was typed still stands.
    p.core.refuse = { ok: false, http: 422, says: 'Type a reason.' };
    await p.press('Save changes');
    p.core.refuse = { ok: false, http: 409, code: 'newerValue', says: 'A scorer sent a newer value for Red: Gears.' };
    await p.press('Save changes');
    expect(p.core.posts.at(-1)).toMatchObject(['/api/review/adjust', { saw: { [GEARS]: { red: 6 } } }]);
    expect(p.text()).toContain('Red scorer 7 \u00b7 Not saved');
    p.core.refuse = null;
    await p.press('Save changes');
    expect(p.core.posts.at(-1)).toMatchObject(['/api/review/adjust', { values: { [GEARS]: 5 }, saw: { [GEARS]: { red: 7 } }, reason: 'Counted it myself.' }]);
  });
});

describe('a running match on the head referee panel', () => {
  const running = () => {
    const a = review(4, undefined, { state: 'running' });
    const foul = (side: string) => ({ label: `${side}: Minor fouls`, kind: 'count', side, entry: 'headReferee', min: 0, max: null });
    return {
      ...a,
      stations: [{ stationId: 'red', side: 'red', label: 'Red scorer', lastSeenMsAgo: null }],
      view: { ...a.view, missing: ['red'], paths: { 's.red.minorFouls': foul('red'), 's.blue.minorFouls': foul('blue') } },
    };
  };
  it('opens the fouls and shows the stations, and keeps the rest closed with a reason', async () => {
    const p = await panel(running());
    expect(p.text()).toContain('The match is running. Fouls are open now.');
    expect(p.text()).toContain('Stations');
    expect(p.text()).toContain('Not signed in');
    for (const closed of ['Disqualify a team', 'Mark lost', 'Set a value', 'Fouls are not checked yet.']) expect(p.text(), closed).not.toContain(closed);
    const plus = p.app.all().find((el) => (el.getAttribute('aria-label') ?? '').startsWith('One more:'))!;
    plus.click();
    await p.poll();
    expect(p.core.posts.at(-1)).toMatchObject(['/api/review/adjust', { matchKey: 'demo:qm4', add: { 's.red.minorFouls': 1 } }]);
  });

  it('sends each foul tap as its own change, and sends a tap with no answer again as the same one', async () => {
    const p = await panel(running());
    const plus = () => p.app.all().find((el) => (el.getAttribute('aria-label') ?? '').startsWith('One more:'))!;
    plus().click();
    plus().click();
    await vi.advanceTimersByTimeAsync(10);
    const taps = () => p.core.posts.filter(([url]) => url === '/api/review/adjust').map(([, body]) => body as { add: Record<string, number>; tap: string });
    expect(taps().map((t) => t.add)).toEqual([{ 's.red.minorFouls': 1 }, { 's.red.minorFouls': 1 }]);
    expect(taps()[0]!.tap).not.toBe(taps()[1]!.tap);
    // The core took it, and the answer was lost.
    p.core.lost = 1;
    plus().click();
    await vi.advanceTimersByTimeAsync(3000);
    expect(taps()).toHaveLength(4);
    expect(taps()[3]).toEqual(taps()[2]);
    p.core.lost = 99;
    plus().click();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(new Set(taps().slice(4).map((t) => t.tap)).size).toBe(1);
    expect(p.text()).toContain('The last foul tap got no answer.');
  });
});

describe('the head referee panel with two fields', () => {
  /** Answers as the core does: the match asked for, else one waiting for review, else a running one. */
  const twoFields = (states: Record<number, string>) => (url: string) => {
    const all = Object.entries(states).map(([n, state]) => review(Number(n), [`9991${n}`, `9992${n}`], { state }));
    const asked = new URL(url, 'http://core').searchParams.get('match');
    const inState = (...s: string[]) => all.find((a) => s.includes(a.view.record.state));
    const hit = asked ? all.find((a) => a.matchKey === asked) : (inState('scoring', 'underReview') ?? inState('running'));
    return { ...(hit ?? nothingWaiting), candidates: all.flatMap((a) => a.candidates) };
  };

  it('stays on the running match it opened when a match on the other field ends, and offers a button to it', async () => {
    const states: Record<number, string> = { 1: 'running', 2: 'running' };
    const p = await panel(twoFields(states));
    expect(p.text()).toContain('99911');
    states[2] = 'scoring';
    await p.poll();
    await p.poll();
    expect(p.text()).toContain('99911');
    expect(p.text()).not.toContain('99912');
    expect(p.text()).toContain('Qualification 2 is waiting for review.');
    // Under the fouls, so no foul button moves when it appears.
    expect(p.text().indexOf('is waiting for review.')).toBeGreaterThan(p.text().indexOf('The match is running.'));
    states[1] = 'scoring';
    await p.poll();
    expect(p.text()).toContain('99911');
    await p.press('Open Qualification 2');
    expect(p.text()).toContain('99912');
    await p.poll();
    expect(p.text()).toContain('99912');
    expect(p.text()).toContain('Qualification 1 is waiting for review.');
  });

  it('moves on by itself once its match is committed', async () => {
    const states: Record<number, string> = { 1: 'underReview', 2: 'underReview' };
    const p = await panel(twoFields(states));
    states[1] = 'committed';
    await p.poll();
    expect(p.text()).toContain('99912');
    expect(p.text()).not.toContain('is waiting for review.');
  });
});

describe('values nobody entered on the head referee panel', () => {
  it('lists them by station, with the count the desk shows', async () => {
    const a = review(4);
    const p = await panel({
      ...a,
      stations: [{ stationId: 'red', side: 'red', label: 'Red scorer', lastSeenMsAgo: 100 }],
      view: { ...a.view, paths: { 'r.red.red1.park': { label: 'Red team 99901: Parked', kind: 'boolean', side: 'red', entry: 'endOfMatch', team: '99901' } }, entries: { red: { rev: 2, final: true, enteredAt: '' } }, sentFinal: ['red'], entered: [{ stationId: 'red', entered: 5, total: 6, untouched: ['r.red.red1.park'] }] },
    });
    expect(p.text()).toContain('Red scorer, 5 of 6 entered');
    expect(p.text()).toContain('Revision 2, 5 of 6 entered');
    expect(p.app.all().find((el) => el.tagName === 'LI')!.textContent).toBe('Red team 99901: Parked');
  });

  it('puts Disqualify above the stations and the breakdown, so it does not start under the action bar', async () => {
    const p = await panel(review(4));
    expect(p.text().indexOf('Disqualify')).toBeLessThan(p.text().indexOf('Stations'));
  });
});

describe('signing in with Enter or the keyboard Go key', () => {
  /** Types a code and submits with the box still focused, as Enter and Go do. */
  const enter = async (p: Awaited<ReturnType<typeof panel>>, code: string) => {
    const box = p.app.all().find((el) => el.tagName === 'INPUT')!;
    box.focus();
    box.value = code;
    await p.signIn();
  };

  it('opens the panel on a right code', async () => {
    const p = await panel({ http: 401 });
    p.core.signedIn = review(4);
    await enter(p, 'right');
    expect(p.text()).not.toContain('Sign in');
    expect(p.text()).toContain('87');
  });

  it('drops the wrong code line when the next code is sent, and opens the panel', async () => {
    const p = await panel({ http: 401 });
    p.core.signedIn = review(4);
    await enter(p, 'wrong');
    expect(p.text()).toContain('That code is not right.');
    const form = p.app.all().find((el) => el.tagName === 'FORM')!;
    p.app.all().find((el) => el.tagName === 'INPUT')!.value = 'right';
    for (const fn of form.listeners.get('submit') ?? []) fn({ preventDefault: () => undefined });
    expect(p.text()).not.toContain('That code is not right.');
    await vi.advanceTimersByTimeAsync(10);
    expect(p.text()).toContain('87');
  });
});
