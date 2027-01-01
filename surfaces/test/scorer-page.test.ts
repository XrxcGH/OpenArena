/**
 * The scorer tablet run as a page, over a small stand-in DOM: a spare tablet
 * open on the same station follows what the other tablet sent, and never sends
 * old values as if they were made from the newest ones.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { El } from './el.js';

const KEY = 'demo:qm4';
const T1 = '2026-12-20T17:00:00.000Z';
const AUTO = 's.red.autoGears';
const TELEOP = 's.red.teleopGears';
const css = readFileSync(new URL('../score/score.css', import.meta.url), 'utf8');

/** Runs scorer.js for the Red station against a desk that refuses stale entries, as the core does. */
async function tablet(first: Record<string, number>, saved: Record<string, unknown> = {}, signedOut = false) {
  vi.useFakeTimers();
  vi.resetModules();
  const page = new El('body');
  const ids = new Map<string, El>();
  for (const id of ['app', 'actions', 'hint', 'send', 'tb-station', 'tb-match']) {
    const el = new El(id === 'send' ? 'button' : 'main');
    el.setAttribute('id', id);
    page.append(el);
    ids.set(id, el);
  }
  const match = { matchKey: KEY, level: 'qualification', number: 4, fieldId: '1', sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99902'] }] };
  const count = (label: string) => ({ label, kind: 'count', min: 0, max: 20, choices: null, side: 'red', entry: 'scorer' });
  const desk = {
    entry: { rev: 1, device: 'other', flat: first } as { rev: number; device: string; flat: Record<string, number> },
    taken: false,
    signedOut,
    claim: 'free',
    down: false,
    broken: false,
    state: 'running',
    final: false,
    listed: true,
    sentBack: null as { reason: string } | null,
    sent: [] as Array<{ device: string; seq: number; seenRev: number; values: Record<string, number> }>,
  };
  const answer = (url: string, body: string | undefined): { status: number; body: unknown } => {
    if (url === '/api/session/sign-in') {
      desk.signedOut = false;
      return { status: 200, body: { ok: true } };
    }
    if (desk.signedOut) return { status: 401, body: { ok: false, says: 'Sign in first.' } };
    if (desk.broken) return { status: 500, body: { ok: false } };
    if (url.startsWith('/api/score/context')) {
      const m = { ...match, state: desk.state, paths: { [AUTO]: count('AUTO gears'), [TELEOP]: count('TELEOP gears') }, myEntry: { ...desk.entry, enteredAt: T1, ...(desk.final ? { final: true } : {}) }, sentBack: desk.sentBack, revs: { red: desk.entry.rev }, returns: 0 };
      return { status: 200, body: { ok: true, packName: 'Demo', stations: [{ stationId: 'red', label: 'Red scorer', side: 'red' }], matches: desk.listed ? [m] : [], says: null, stationClaim: desk.claim, stationSays: desk.claim === 'other' ? 'Another tablet has it.' : null } };
    }
    if (url === '/api/score/entry') {
      const item = JSON.parse(body ?? '{}') as (typeof desk.sent)[number];
      desk.sent.push(item);
      if (desk.taken) return { status: 409, body: { ok: false, code: 'stationTaken', says: 'Another tablet has it.' } };
      if (desk.entry.device !== item.device && item.seenRev < desk.entry.rev) return { status: 409, body: { ok: false, code: 'staleEntry', says: 'Check the values.' } };
      desk.entry = { rev: desk.entry.rev + 1, device: item.device, flat: item.values };
      return { status: 200, body: { ok: true } };
    }
    if (url === '/api/score/presence') return { status: 200, body: { ok: true } };
    return { status: 200, body: { pack: null, profile: null } };
  };
  const stored = new Map<string, string>(Object.entries(saved).map(([k, v]) => [`openarena.score.${k}`, JSON.stringify(v)]));
  vi.stubGlobal('localStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) });
  vi.stubGlobal('location', { search: '?station=red' });
  vi.stubGlobal('HTMLInputElement', class {});
  const win = new Map<string, () => void>();
  vi.stubGlobal('window', { addEventListener: (type: string, fn: () => void) => void win.set(type, fn) });
  let focused: El | null = null;
  vi.stubGlobal('document', {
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
    getElementById: (id: string) => ids.get(id) ?? null,
  });
  vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
    if (desk.down) throw new Error('offline');
    const r = answer(url, init?.body);
    return { ok: r.status < 400, status: r.status, json: async () => structuredClone(r.body) };
  });
  const actual = await vi.importActual<typeof import('../shared/tablet.js')>('../shared/tablet.js');
  const pub = { meta: { eventKey: 'demo' }, matches: { byKey: { [KEY]: { match, state: 'running', startedAt: T1, period: null } } as Record<string, unknown> & { [KEY]: { state: string } }, onField: { 1: KEY } }, teams: {}, results: {} };
  vi.doMock('../shared/tablet.js', () => ({ ...actual, tabletState: () => pub }));
  await import('../score/scorer.js');
  await vi.advanceTimersByTimeAsync(10);

  const app = ids.get('app')!;
  const press = async (find: (el: El) => boolean) => {
    const b = app.all().find((el) => el.tagName === 'BUTTON' && find(el));
    expect(b).toBeDefined();
    b!.click();
    // The tap sends 800 ms later.
    await vi.advanceTimersByTimeAsync(1000);
  };
  return {
    desk,
    /** What the live feed says about the match, which can be ahead of the last poll. */
    feed: (state: string) => void (pub.matches.byKey[KEY].state = state),
    /** The match after it was on the field and was stopped, while this tablet missed that it was loaded. */
    nextStopped: () => {
      pub.matches.byKey['demo:qm5'] = { match: { ...match, matchKey: 'demo:qm5', number: 5 }, state: 'aborted' };
      pub.matches.onField[1] = 'demo:qm5';
    },
    send: () => ids.get('send')!,
    poll: () => vi.advanceTimersByTimeAsync(2000),
    /** The other tablet's newest entry reaches the desk. */
    other: (flat: Record<string, number>) => void (desk.entry = { rev: desk.entry.rev + 1, device: 'other', flat }),
    more: (label: string) => press((el) => el.getAttribute('aria-label') === `One more: ${label}`),
    press: (label: string) => press((el) => el.textContent === label),
    shown: () => app.all().filter((el) => el.tagName === 'OUTPUT').map((el) => el.textContent),
    text: () => app.textContent,
    hint: () => ids.get('hint')!.textContent,
    footer: ids.get('actions')!,
    /** The rows' controls and the page's order around them, which must outlive every change of state. */
    controls: () => app.all().filter((el) => el.tagName === 'BUTTON' && /^One /.test(el.getAttribute('aria-label') ?? '')),
    missing: () => app.all().filter((el) => el.getAttribute('data-missing') !== null).length,
    /** The hidden lines that hold the band's place. */
    sizes: () => app.all().map((el) => el.getAttribute('data-text') ?? ''),
    down: (on = app) => (on.listeners.get('pointerdown') ?? []).forEach((fn) => fn({})),
    up: () => win.get('pointerup')!(),
  };
}

// The first import of the page and everything it uses is slow on a busy computer.
vi.setConfig({ testTimeout: 60_000 });

afterEach(() => {
  vi.doUnmock('../shared/tablet.js');
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('signing in on a scorer tablet with Enter or the keyboard Go key', () => {
  it('opens entry while the code box still has the focus', async () => {
    const t = await tablet({ [AUTO]: 1 }, {}, true);
    const all = () => (document as unknown as { body: El }).body.all();
    all().find((el) => el.tagName === 'INPUT')!.focus();
    for (const fn of all().find((el) => el.tagName === 'FORM')!.listeners.get('submit') ?? []) fn({ preventDefault: () => undefined });
    await vi.advanceTimersByTimeAsync(10);
    expect(t.text()).not.toContain('Sign in');
    expect(t.shown()).toEqual(['1', '0']);
  });
});

describe('a spare scorer tablet', () => {
  it("shows the other tablet's latest values, and its next tap adds to them", async () => {
    const t = await tablet({ [AUTO]: 1 });
    expect(t.shown()).toEqual(['1', '0']);
    for (let n = 2; n <= 6; n += 1) t.other({ [AUTO]: n });
    await t.poll();
    expect(t.shown()).toEqual(['6', '0']);
    await t.more('TELEOP gears');
    expect(t.desk.sent).toMatchObject([{ values: { [AUTO]: 6, [TELEOP]: 1 }, seenRev: 6 }]);
    expect(t.desk.entry).toMatchObject({ rev: 7, flat: { [AUTO]: 6, [TELEOP]: 1 } });
    // Its own entry is the desk's now. When the other tablet takes over again, this one follows once more.
    await t.more('TELEOP gears');
    expect(t.desk.entry).toMatchObject({ rev: 8, flat: { [AUTO]: 6, [TELEOP]: 2 } });
    t.other({ [AUTO]: 6, [TELEOP]: 3 });
    await t.poll();
    expect(t.shown()).toEqual(['6', '3']);
  });

  it('never sends a tap made on old values over newer ones, until a person says so', async () => {
    const t = await tablet({ [AUTO]: 1 });
    t.desk.taken = true;
    await t.more('TELEOP gears');
    t.other({ [AUTO]: 6 });
    t.desk.taken = false;
    await t.poll();
    // The tap is not lost: the refused entry and its values stay.
    expect(t.shown()).toEqual(['1', '1']);
    await t.more('TELEOP gears');
    expect(t.desk.sent.at(-1)).toMatchObject({ values: { [AUTO]: 1, [TELEOP]: 2 }, seenRev: 1 });
    expect(t.desk.entry.flat).toEqual({ [AUTO]: 6 });
    expect(t.text()).toContain('Check the values.');
    // Send again is a person's word that these values are right, and so is a tap after it.
    t.desk.down = true;
    await t.press('Send again');
    await t.more('TELEOP gears');
    t.desk.down = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.desk.entry.flat).toEqual({ [AUTO]: 1, [TELEOP]: 3 });
  });

  it("goes back to the desk's values when the refused entry is discarded", async () => {
    const t = await tablet({ [AUTO]: 1 });
    t.desk.taken = true;
    await t.more('TELEOP gears');
    t.other({ [AUTO]: 6 });
    t.desk.taken = false;
    await t.poll();
    await t.press('Discard');
    await t.press('Yes, throw these away');
    expect(t.shown()).toEqual(['6', '0']);
    await t.more('AUTO gears');
    expect(t.desk.entry.flat).toEqual({ [AUTO]: 7 });
  });
});

describe('the counts on a scorer tablet', () => {
  it('stay when the desk answers with an error', async () => {
    const t = await tablet({ [AUTO]: 1 });
    t.desk.broken = true;
    await t.more('TELEOP gears');
    await t.poll();
    expect(t.shown()).toEqual(['1', '1']);
    t.desk.broken = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.desk.entry.flat).toEqual({ [AUTO]: 1, [TELEOP]: 1 });
  });

  it('stay when a page that was open for more than a day is opened again in the match', async () => {
    const mine = { attempt: `demo|${T1}`, values: { [AUTO]: 1, [TELEOP]: 4 }, rev: 1, unsent: true };
    const t = await tablet({ [AUTO]: 1 }, { draftsAt: Date.now() - 90_000_000, 'drafts.v2': { [KEY]: mine } });
    expect(t.shown()).toEqual(['1', '4']);
  });
});

describe('a review that starts on its own', () => {
  it('never reads as sent back while the last poll still says scoring', async () => {
    const t = await tablet({ [AUTO]: 1 });
    t.desk.state = 'scoring';
    t.desk.final = true;
    t.feed('scoring');
    await t.poll();
    expect(t.send().textContent).toContain('Sent');
    t.feed('underReview');
    await t.poll();
    expect(t.text()).not.toContain('sent this back');
    expect(t.send().textContent).toContain('Sent');
    t.desk.state = 'underReview';
    await t.poll();
    expect(t.text()).not.toContain('sent this back');
    // Back in scoring once the feed has caught up: the head referee did send it back.
    t.desk.state = 'scoring';
    t.desk.final = false;
    t.feed('scoring');
    await t.poll();
    expect(t.text()).toContain('sent this back');
    expect(t.send().disabled).toBe(false);
  });

  it('leaves Send final on for a station that was marked lost', async () => {
    const t = await tablet({ [AUTO]: 1 });
    t.desk.state = 'underReview';
    t.feed('underReview');
    await t.poll();
    expect(t.send().textContent).toContain('Send final');
    expect(t.send().disabled).toBe(false);
  });
});

describe('the end of the match', () => {
  it('keeps the same controls in the same place, and a tap after 0:00 still counts', async () => {
    const t = await tablet({ [AUTO]: 1 });
    const before = t.controls();
    expect(before).toHaveLength(4);
    t.desk.state = 'scoring';
    t.feed('scoring');
    await t.poll();
    expect(t.text()).toContain('Check every value against the field.');
    expect(t.controls()).toEqual(before);
    before[1]!.click();
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.desk.entry.flat).toEqual({ [AUTO]: 2 });
  });

  it('draws nothing under a finger until the tap lands', async () => {
    const t = await tablet({ [AUTO]: 1 });
    t.down();
    t.desk.state = 'underReview';
    t.desk.final = true;
    t.feed('underReview');
    // The poll lands while the finger is down; hold it within one tap.
    await vi.advanceTimersByTimeAsync(1400);
    expect(t.controls().some((b) => !b.disabled)).toBe(true);
    t.up();
    await vi.advanceTimersByTimeAsync(100);
    await t.poll();
    expect(t.controls().every((b) => b.disabled)).toBe(true);
  });

  it('says a refused entry in the band above the rows, and puts its card under them', async () => {
    const t = await tablet({ [AUTO]: 1 });
    t.desk.taken = true;
    await t.more('TELEOP gears');
    expect(t.text()).toContain('The desk refused an entry.');
    expect(css).toMatch(/\.has-rows > \.fs-held-list \{ order: 1; \}/);
  });
});

describe('a final that is committed', () => {
  it('stays on the page until the next match, and makes way when that one was stopped', async () => {
    const t = await tablet({ [AUTO]: 1 });
    t.desk.state = 'scoring';
    t.desk.final = true;
    t.feed('scoring');
    await t.poll();
    t.desk.listed = false;
    t.feed('committed');
    await t.poll();
    expect(t.shown()).toEqual(['1', '0']);
    t.nextStopped();
    await t.poll();
    expect(t.shown()).toEqual([]);
    expect(t.text()).toContain('This match was stopped.');
  });
});

describe('a match sent back', () => {
  const back = async (reason: string, saved: Record<string, unknown> = {}) => {
    const t = await tablet({ [AUTO]: 1, [TELEOP]: 2 }, saved);
    t.desk.state = 'scoring';
    t.desk.sentBack = { reason };
    t.feed('scoring');
    await t.poll();
    return t;
  };
  /** An entry the desk refused earlier, kept on the tablet. */
  const refused = (matchKey: string, code = 'staleEntry') => ({
    'held.v1': [{ item: { matchKey, stationId: 'red', device: 'me', seq: 1, values: { [AUTO]: 1 }, enteredAt: T1 }, says: 'Old refusal.', problems: [], code, heldAt: T1, eventKey: 'demo', title: matchKey, lines: [] }],
  });

  it('keeps the reason on the page while the tablet is offline, and says it is offline in the bottom bar', async () => {
    const t = await back('Red 1 did not park');
    t.desk.down = true;
    await t.poll();
    expect(t.text()).toContain('The head referee sent this back: Red 1 did not park.');
    expect(t.hint()).toContain('This tablet is offline.');
    t.desk.down = false;
    await t.poll();
    expect(t.text()).toContain('Red 1 did not park');
    expect(t.hint()).not.toContain('offline');
  });

  it('keeps the reason with a refused entry on the tablet, for this match or another', async () => {
    for (const key of [KEY, 'demo:qm3']) {
      const t = await back('Red 1 did not park', refused(key));
      expect(t.text(), key).toContain('Red 1 did not park');
      expect(t.text(), key).not.toContain('The desk refused an entry.');
    }
  });

  it('keeps the reason while another tablet holds the station, and says so in the bottom bar', async () => {
    const t = await back('Red 1 did not park');
    t.desk.claim = 'other';
    await t.poll();
    expect(t.text()).toContain('Red 1 did not park');
    expect(t.hint()).toContain('Another tablet already scores this station.');
  });

  it('never lets an entry refused in another match, or an earlier run, take the place of the check', async () => {
    for (const saved of [refused('demo:qm3'), refused(KEY, 'earlierRun')]) {
      const t = await tablet({ [AUTO]: 1 }, saved);
      t.desk.state = 'scoring';
      t.feed('scoring');
      await t.poll();
      expect(t.text()).toContain('1 not entered');
      expect(t.text()).not.toContain('The desk refused an entry.');
      // Its card is still on the page.
      expect(t.text()).toContain('Old refusal.');
    }
  });

  it('holds a place for the longest reason, and never grows past it', async () => {
    const t = await tablet({ [AUTO]: 1 });
    expect(Math.max(...t.sizes().map((x) => x.length))).toBeGreaterThan(200);
    const now = /\.scorer \.sc-slot > \.sc-now \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(now).toMatch(/position: absolute/);
    expect(now).toMatch(/overflow-y: auto/);
  });
});

describe('a tap on the bottom button', () => {
  /** Everything is entered, and the change the page before did not send goes out by itself while the match runs. */
  const unsent = async () => {
    const t = await tablet({ [AUTO]: 1, [TELEOP]: 2 }, { 'drafts.v2': { [KEY]: { attempt: `demo|${T1}`, values: { [AUTO]: 1, [TELEOP]: 3 }, rev: 1, unsent: true } } });
    expect(t.desk.sent).toMatchObject([{ values: { [AUTO]: 1, [TELEOP]: 3 } }]);
    expect(t.desk.sent[0]).not.toHaveProperty('final');
    expect(t.send().textContent).toBe('You can send at 0:00');
    return t;
  };

  it('started on the old words never sends the final when the match ends under the finger', async () => {
    const t = await unsent();
    // The next poll lands while the finger is down.
    await vi.advanceTimersByTimeAsync(1000);
    t.down(t.footer);
    t.desk.state = 'scoring';
    t.feed('scoring');
    await vi.advanceTimersByTimeAsync(1400);
    expect(t.send().textContent).toBe('You can send at 0:00');
    t.send().click();
    t.up();
    await t.poll();
    expect(t.desk.sent).toHaveLength(1);
    // The next tap, on the new words, does send it.
    t.down(t.footer);
    t.send().click();
    t.up();
    await t.poll();
    expect(t.desk.sent.at(-1)).toMatchObject({ final: true });
  });

  it('does nothing when it was held until the button changed', async () => {
    const t = await unsent();
    t.down(t.footer);
    t.desk.state = 'scoring';
    t.feed('scoring');
    await vi.advanceTimersByTimeAsync(4000);
    expect(t.send().textContent).toContain('Send final');
    t.send().click();
    t.up();
    await t.poll();
    expect(t.desk.sent).toHaveLength(1);
    // A key press has no finger under it and still works.
    t.send().click();
    await t.poll();
    expect(t.desk.sent).toHaveLength(2);
    expect(t.desk.sent[1]).toMatchObject({ final: true });
  });

  it('opens the list at once when values are missing', async () => {
    const t = await tablet({ [AUTO]: 1 });
    t.desk.state = 'scoring';
    t.feed('scoring');
    await t.poll();
    t.down(t.footer);
    t.send().click();
    expect(t.footer.all().find((el) => el.getAttribute('role') === 'alertdialog')!.classList.contains('fs-hidden')).toBe(false);
    expect(t.send().disabled).toBe(true);
  });
});

describe('values nobody entered', () => {
  const over = async (first: Record<string, number>) => {
    const t = await tablet(first);
    expect(t.missing()).toBe(0);
    t.desk.state = 'scoring';
    t.feed('scoring');
    await t.poll();
    return t;
  };
  const button = (t: Awaited<ReturnType<typeof tablet>>, label: string) => t.footer.all().find((el) => el.tagName === 'BUTTON' && el.textContent === label)!;
  const sheet = (t: Awaited<ReturnType<typeof tablet>>) => t.footer.all().find((el) => el.getAttribute('role') === 'alertdialog')!;

  it('marks them, and not a zero someone entered', async () => {
    const t = await over({ [AUTO]: 0 });
    expect(t.missing()).toBe(1);
    expect(t.text()).toContain('1 not entered');
  });

  it('lists them before Send final, and one tap confirms them all as shown', async () => {
    const t = await over({ [AUTO]: 3 });
    t.send().click();
    await vi.advanceTimersByTimeAsync(100);
    expect(t.desk.sent).toEqual([]);
    expect(sheet(t).classList.contains('fs-hidden')).toBe(false);
    expect(sheet(t).textContent).toContain('One value is not entered.');
    expect(sheet(t).textContent).toContain('TELEOP gears0');
    // A double tap on Send final never confirms them.
    t.send().click();
    await vi.advanceTimersByTimeAsync(100);
    expect(t.desk.sent).toEqual([]);
    button(t, 'These are right. Send final').click();
    await vi.advanceTimersByTimeAsync(100);
    expect(t.desk.sent).toMatchObject([{ final: true, values: { [AUTO]: 3, [TELEOP]: 0 } }]);
    expect(sheet(t).classList.contains('fs-hidden')).toBe(true);
  });

  it('goes back without sending, and sends at once when nothing is missing', async () => {
    const t = await over({ [AUTO]: 3 });
    t.send().click();
    button(t, 'Go back').click();
    expect(sheet(t).classList.contains('fs-hidden')).toBe(true);
    expect(t.send().disabled).toBe(false);
    expect(t.desk.sent).toEqual([]);
    await t.more('TELEOP gears');
    t.send().click();
    await vi.advanceTimersByTimeAsync(100);
    expect(t.desk.sent.at(-1)).toMatchObject({ final: true, values: { [AUTO]: 3, [TELEOP]: 1 } });
  });
});
