/**
 * The two-state Yes and No control (audit medium 16 and 33): a tap sets a
 * value and never flips it, and both choices stay readable.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

class FakeEl {
  attrs: Record<string, string> = {};
  children: unknown[] = [];
  dataset: Record<string, string> = {};
  disabled = false;
  listeners = new Map<string, () => void>();
  constructor(readonly tag: string) {}
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  getAttribute(k: string) {
    return this.attrs[k] ?? null;
  }
  append(...c: unknown[]) {
    this.children.push(...c);
  }
  replaceChildren(...c: unknown[]) {
    this.children = [...c];
  }
  addEventListener(t: string, fn: () => void) {
    this.listeners.set(t, fn);
  }
  click() {
    this.listeners.get('click')?.();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('yesNoControl', () => {
  it('sets, never toggles, and shows which is chosen', async () => {
    vi.stubGlobal('document', { createElement: (t: string) => new FakeEl(t), createTextNode: (t: string) => ({ text: t }) });
    const { yesNoControl } = await import('../shared/tablet.js');
    const picks: boolean[] = [];
    const yn = yesNoControl((v) => picks.push(v), 'Parked');
    const [no, yes] = (yn.el as unknown as FakeEl).children as [FakeEl, FakeEl];
    yn.set(undefined, true);
    expect([no.attrs['aria-pressed'], yes.attrs['aria-pressed']]).toEqual(['true', 'false']);
    yes.click();
    yes.click();
    no.click();
    expect(picks).toEqual([true, true, false]);
    yn.set(true, false);
    expect([no.attrs['aria-pressed'], yes.attrs['aria-pressed']]).toEqual(['false', 'true']);
    expect(no.disabled && yes.disabled).toBe(true);
    expect((yn.el as unknown as FakeEl).attrs.role).toBe('group');
    expect((yn.el as unknown as FakeEl).attrs['aria-label']).toBe('Parked');
  });
});

describe('two-state controls on the pages', () => {
  it('scorer and referee use the Yes and No pair and a real minus sign', async () => {
    const { readFileSync } = await import('node:fs');
    for (const file of ['../score/scorer.js', '../ref/referee.js']) {
      const src = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(src, file).toContain('yesNoControl(');
      expect(src, file).not.toMatch(/value !== true\)/);
      expect(src, file).not.toMatch(/\['-'\]/);
    }
  });
});

describe('the link state in the bar', () => {
  it('says it in plain words, with no glyph characters', async () => {
    const { LINK_ICONS, LINK_WORDS } = await import('../shared/tablet.js');
    expect(LINK_WORDS).toEqual({ connecting: 'Desk: connecting', live: 'Desk: connected', reconnecting: 'Desk: reconnecting' });
    for (const w of Object.values(LINK_WORDS)) expect(w, w).toMatch(/^[A-Za-z :]+$/);
    expect(LINK_ICONS).toEqual({ connecting: 'clock', live: 'check', reconnecting: 'bang' });
  });

  it('draws the icon as an svg before the words, hidden from screen readers', async () => {
    const status = new FakeEl('span');
    vi.stubGlobal('document', {
      createElement: (t: string) => new FakeEl(t),
      createElementNS: (_ns: string, t: string) => new FakeEl(t),
      createTextNode: (t: string) => ({ text: t }),
      getElementById: (id: string) => (id === 'tb-status' ? status : null),
    });
    const { setBar } = await import('../shared/tablet.js');
    for (const [state, words] of [
      ['live', 'Desk: connected'],
      ['reconnecting', 'Desk: reconnecting'],
    ] as const) {
      setBar({ status: state });
      const [svg, text] = status.children as [FakeEl, unknown];
      expect(svg.tag).toBe('svg');
      expect(svg.attrs['aria-hidden']).toBe('true');
      expect(text).toBe(words);
      expect(status.dataset.state).toBe(state);
    }
  });

  it('seeds the pages with the words only, and draws empty states with an icon name', async () => {
    const { readFileSync } = await import('node:fs');
    for (const file of ['../score/index.html', '../ref/index.html']) {
      const src = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(src, file).toContain('aria-live="polite">Desk: connecting</span>');
      expect(src, file).not.toContain('&#8230;');
    }
    for (const file of ['../score/score.js', '../ref/ref.js', '../shared/tablet.js']) {
      const src = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(src, file).not.toMatch(/\\u2298|\\u25F7|\\u2713|\\u27F2/);
    }
    expect(readFileSync(new URL('../score/score.js', import.meta.url), 'utf8')).toContain("emptyState(LINKED_STANDBY, 'x')");
  });
});
