/** Which page a scorer tablet opens, from what the core really sends to it. */
import { initialState } from '@openarena/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { publicState } from '../../apps/core/src/http.js';
import { El } from './el.js';

const event = (fields: number) => ({ ...initialState(), event: { settings: { name: 'Fixture', shortName: 'Fix', programId: 'ftc', seasonPackId: 'ftc-2026-27-biobuzz', timeZone: 'America/Los_Angeles', fields: Array.from({ length: fields }, (_, i) => ({ fieldId: `${i + 1}`, name: `Field ${i + 1}` })) } } }) as never;

/** Runs score.js as a page, with what an earlier visit saved. */
async function tablet(saved: Record<string, unknown> = {}) {
  vi.useFakeTimers();
  vi.resetModules();
  const opened: string[] = [];
  let onState = (_: unknown) => {};
  const reload = vi.fn();
  const kept = new Map(Object.entries(saved).map(([k, v]) => [`openarena.score.${k}`, JSON.stringify(v)]));
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  vi.stubGlobal('location', { search: '?station=red', hash: '', reload });
  vi.stubGlobal('document', { getElementById: () => new El('main'), createElement: (tag: string) => new El(tag) });
  vi.doMock('../score/hand.js', () => ({ startHand: () => void opened.push('drawn') }));
  vi.doMock('../score/scorer.js', () => (opened.push('list'), {}));
  vi.doMock('../shared/client.js', () => ({ opens: () => {}, followSeason: () => () => {}, fetchPublicState: async () => publicState(event(2)) }));
  vi.doMock('../shared/tablet.js', () => ({ startTablet: (o: { onState: typeof onState }) => (onState = o.onState), setBar: () => {}, emptyState: () => new El('div'), segmented: () => {}, yesNoControl: () => {} }));
  vi.doMock('../shared/call-desk.js', () => ({ callStrip: () => {} }));
  await import('../score/score.js');
  return { opened, reload, hears: (state: unknown) => onState(state) };
}

describe('the page of a scorer tablet', () => {
  afterEach(() => {
    vi.doUnmock('../score/hand.js');
    vi.doUnmock('../score/scorer.js');
    vi.doUnmock('../shared/client.js');
    vi.doUnmock('../shared/tablet.js');
    vi.doUnmock('../shared/call-desk.js');
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each([[1, 'drawn'], [2, 'list']])('with %i fields and no crew is the %s one', async (fields, page) => {
    const t = await tablet();
    t.hears(publicState(event(fields)));
    await vi.waitFor(() => expect(t.opened).toEqual([page]));
    expect(t.reload).not.toHaveBeenCalled();
  });

  it('is the list also when only its live link is missing', async () => {
    const t = await tablet();
    await vi.advanceTimersByTimeAsync(4000);
    await vi.waitFor(() => expect(t.opened).toEqual(['list']));
  });

  it('opens again when the saved page is not the right one', async () => {
    const t = await tablet({ pack: 'ftc-2026-27-biobuzz', list: false });
    await vi.advanceTimersByTimeAsync(4000);
    await vi.waitFor(() => expect(t.opened).toEqual(['drawn']));
    t.hears(publicState(event(1)));
    expect(t.reload).not.toHaveBeenCalled();
    t.hears(publicState(event(2)));
    expect(t.reload).toHaveBeenCalledTimes(1);
  });
});
