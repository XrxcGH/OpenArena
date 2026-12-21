/**
 * The two-state Yes and No control (audit medium 16 and 33): a tap sets a
 * value and never flips it, and both choices stay readable.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

class FakeEl {
  attrs: Record<string, string> = {};
  children: unknown[] = [];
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
