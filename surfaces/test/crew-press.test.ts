/** Presses on a crew tablet while an answer of the core is late or missing, over a small stand-in DOM: nothing goes out that the page did not show. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sayAgain } from '../score/hand.js';
import { El } from './el.js';
import { SCENES, desk } from './tablets.js';

// The first import of the page is slow on a busy computer.
vi.setConfig({ testTimeout: 60_000 });

/** Opens a scene from tablets.ts. `late` holds the answers of a path back by this many ms, and `broken` answers with an error. */
async function open(name: string) {
  vi.useFakeTimers();
  vi.resetModules();
  const d = desk(SCENES.find((s) => s.name === name)!.make());
  const app = new El('div');
  const stored = new Map<string, string>();
  const net = { late: {} as Record<string, number>, broken: '' };
  vi.stubGlobal('localStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) });
  vi.stubGlobal('document', { body: app, activeElement: null, addEventListener: () => undefined, createElement: (t: string) => new El(t), createElementNS: (_: string, t: string) => new El(t), createTextNode: (t: string) => t, getElementById: () => null, documentElement: new El('html'), querySelector: () => null });
  vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
    const path = url.split('?')[0]!;
    const r = path === net.broken ? { status: 500, body: { ok: false } } : url.startsWith('/api/agree') ? { status: 200, body: { ok: true } } : d.api!(url, init?.body ? JSON.parse(init.body) : null);
    if (!r) throw new Error('offline');
    const body = structuredClone(r.body);
    if (net.late[path]) await new Promise((done) => setTimeout(done, net.late[path]));
    return { ok: r.status < 400, status: r.status, json: async () => body };
  });
  vi.doMock('../shared/tablet.js', () => ({ tabletState: () => d.state, tabletNow: () => Date.now(), tabletLive: () => ({}) }));
  const calls: any = { calls: [], refused: [], settle: () => undefined, flush: async () => true };
  const button = (words: string) => app.all().find((b) => b.tagName === 'button' && b.textContent.startsWith(words));
  return { d, app, net, calls, button, wait: (ms: number) => vi.advanceTimersByTimeAsync(ms), sent: (path: string) => d.posts.filter((p) => p.path === path).map((p) => p.body) };
}

afterEach(() => {
  vi.doUnmock('../shared/tablet.js');
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('READY on the tablet of a referee who also scores the climbs', () => {
  for (const how of ['late', 'broken'] as const) {
    it(`sends no climbs while the ones the desk has are ${how}, and says to wait`, async () => {
      const t = await open('05-referee-thumbs');
      if (how === 'late') t.net.late['/api/score/context'] = 3000;
      else t.net.broken = '/api/score/context';
      const { startReferee } = await import('../ref/referee-tablet.js');
      const { startEntry } = await import('../score/entry.js');
      const entry = startEntry({ pub: () => t.d.state, titleOf: () => 'Q14', changed: () => undefined });
      const page = startReferee(t.app as any, { first: t.d.api!('/api/referee/context', null)!.body, season: () => t.d.season, entry, calls: t.calls, lost: () => undefined, signIn: () => undefined } as any);
      await t.wait(1100);
      t.button('READY')!.click();
      await t.wait(100);
      expect(t.sent('/api/score/entry')).toEqual([]);
      expect(t.sent('/api/referee/vote')).toEqual([]);
      expect(t.app.textContent).toContain('The climbs are not on this tablet yet. Wait a moment, then press it again.');
      t.net.broken = '';
      await t.wait(6000);
      t.button('READY')!.click();
      await t.wait(4000);
      // What the desk had, now as the final of this place.
      expect(t.sent('/api/score/entry')).toMatchObject([{ final: true, values: (t.d.api!('/api/score/context', null)!.body as any).matches[0].myEntry.flat }]);
      expect(t.sent('/api/referee/vote')).toMatchObject([{ vote: 'ready' }]);
      page.stop();
    });
  }
});

describe('SUBMIT on the tablet of the head referee', () => {
  it('sends what the page showed at the press, not a newer answer that is not drawn yet', async () => {
    const t = await open('07f-head-count-only');
    const { startHead } = await import('../ref/head-tablet.js');
    const page = startHead(t.app as any, { first: t.d.api!('/api/review', null)!.body, fieldId: '1', season: () => t.d.season, calls: t.calls, lost: () => undefined });
    await t.wait(900);
    const was = t.d.view.submit.fingerprint;
    expect(t.button('SUBMIT TO DESK')!.disabled).toBe(false);
    t.net.late['/api/crew'] = 3000;
    t.d.view.submit.fingerprint = 'a-newer-score';
    // The newest answer is here, and the page draws it a moment later.
    await t.wait(110);
    t.button('SUBMIT TO DESK')!.click();
    await t.wait(10);
    expect(t.sent('/api/review/submit')).toEqual([{ matchKey: 'demo:qm14', fingerprint: was, allSeen: true }]);
    // The core refuses it, and the next press is about the score on the page.
    await t.wait(5000);
    t.button('SUBMIT TO DESK')!.click();
    await t.wait(10);
    expect(t.sent('/api/review/submit').at(-1)).toMatchObject({ fingerprint: 'a-newer-score' });
    page.stop();
  });
});

describe('a no-show on the review page of the head referee', () => {
  it('stands there with what it does', async () => {
    const t = await open('07f-head-count-only');
    const api = t.d.api!;
    t.d.api = (url: string, body: any) => {
      const r: any = api(url, body);
      if (r?.body.view && url.startsWith('/api/review')) r.body.view.noShows = [{ side: 'blue', team: '99907', counts: 'zero' }, { side: 'red', team: '99901', counts: 'notCounted' }];
      return r;
    };
    const { startHead } = await import('../ref/head-tablet.js');
    const page = startHead(t.app as any, { first: t.d.api!('/api/review', null)!.body, fieldId: '1', season: () => t.d.season, calls: t.calls, lost: () => undefined });
    await t.wait(900);
    expect(t.app.textContent).toContain('Team 99907 is a no-show. It gets 0 points and 0 ranking points.');
    expect(t.app.textContent).toContain('Team 99901 is a no-show. This match does not count for it.');
    page.stop();
  });
});

describe("a scorer's answer about the HUBs that did not reach the core", () => {
  const mem = { run: 'demo:qm14|t1', first: 'red' };
  it('goes again only in its own run, while the core has none', () => {
    expect(sayAgain(mem, 'demo:qm14|t1', { state: 'running', goalFirst: null }, {})).toBe(true);
    // Somebody answered since: the public state of this tablet does not have it yet.
    expect(sayAgain(mem, 'demo:qm14|t1', { state: 'running', goalFirst: { side: 'blue', by: 'person' } }, {})).toBe(false);
    expect(sayAgain(mem, 'demo:qm14|t1', { state: 'running', goalFirst: null }, { goalFirst: { side: 'blue' } })).toBe(false);
    expect(sayAgain(mem, 'demo:qm14|t2', { state: 'running', goalFirst: null }, {})).toBe(false);
    expect(sayAgain(mem, 'demo:qm14|t1', { state: 'scoring', goalFirst: null }, {})).toBe(false);
    expect(sayAgain({ ...mem, first: null }, 'demo:qm14|t1', { state: 'running' }, {})).toBe(false);
  });
});
