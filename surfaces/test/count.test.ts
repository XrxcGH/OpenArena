import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clampCount, countBox, countHeld, redraw, typedCount } from '../shared/count.js';

/** A tiny stand-in for the few DOM parts count.js uses. Vitest runs these in Node. */
interface FakeBox {
  type: string;
  className: string;
  value: string;
  disabled: boolean;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  selectionStart: number | null;
  selectionEnd: number | null;
  setAttribute(k: string, v: string): void;
  addEventListener(type: string, fn: (e: { key?: string; preventDefault(): void }) => void): void;
  fire(type: string, e?: { key?: string }): void;
  focus(): void;
  select(): void;
  setSelectionRange(a: number, b: number): void;
}

const doc: { activeElement: unknown; createElement: (tag: string) => FakeBox } = {
  activeElement: null,
  createElement: () => {
    const listeners: Record<string, Array<(e: { key?: string; preventDefault(): void }) => void>> = {};
    const box: FakeBox = {
      type: '',
      className: '',
      value: '',
      disabled: false,
      dataset: {},
      attrs: {},
      selectionStart: 0,
      selectionEnd: 0,
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
      addEventListener(type, fn) {
        (listeners[type] ??= []).push(fn);
      },
      fire(type, e = {}) {
        for (const fn of listeners[type] ?? []) fn({ ...e, preventDefault() {} });
      },
      focus() {
        doc.activeElement = this;
      },
      select() {
        this.selectionStart = 0;
        this.selectionEnd = this.value.length;
      },
      setSelectionRange(a, b) {
        this.selectionStart = a;
        this.selectionEnd = b;
      },
    };
    return box;
  },
};

/** A page root that holds one count box, rebuilt by every draw(). */
function page(value: () => number, onCommit: (n: number) => void) {
  let boxes: FakeBox[] = [];
  let draws = 0;
  const root = { querySelectorAll: (sel: string) => (sel === 'input.fs-count-input' ? boxes : []) as unknown as Element[] };
  const draw = () => {
    draws++;
    boxes = [countBox({ label: 'FUEL scored in AUTO', path: 'red.autoFuel', value: value(), min: 0, max: 999, disabled: false, onCommit }) as unknown as FakeBox];
  };
  return { root, draw, box: () => boxes[0]!, draws: () => draws };
}

describe('the typed count box', () => {
  beforeEach(() => {
    (globalThis as { document?: unknown }).document = doc;
    doc.activeElement = null;
  });
  afterEach(() => {
    delete (globalThis as { document?: unknown }).document;
  });

  it('shows only when the max is missing or at least 100, so no FTC or fictional field changes', () => {
    expect(typedCount({ max: null })).toBe(true);
    expect(typedCount({})).toBe(true);
    expect(typedCount({ max: 999 })).toBe(true);
    expect(typedCount({ max: 100 })).toBe(true);
    expect(typedCount({ max: 99 })).toBe(false);
    expect(typedCount({ max: 60 })).toBe(false);
    expect(typedCount({ max: 3 })).toBe(false);
  });

  it('clamps a typed number to the field and keeps the last value for anything else', () => {
    expect(clampCount('120', 7, 0, 999)).toBe(120);
    expect(clampCount(' 42 ', 7, 0, 999)).toBe(42);
    expect(clampCount('-3', 7, 0, 999)).toBe(0);
    expect(clampCount('abc', 7, 0, 999)).toBe(7);
    expect(clampCount('', 7, 0, 999)).toBe(7);
    expect(clampCount('1.5', 7, 0, 999)).toBe(7);
    expect(clampCount('5000', 7, 0, 999)).toBe(999);
    expect(clampCount('5000', 7, null, null)).toBe(5000);
  });

  it('says what it is for, opens a number pad, and commits on change, Enter, or blur, never per keystroke', () => {
    const commits: number[] = [];
    const box = countBox({ label: 'FUEL scored in AUTO', path: 'red.autoFuel', value: 4, min: 0, max: 999, disabled: false, onCommit: (n) => commits.push(n) }) as unknown as FakeBox;
    expect(box.attrs['aria-label']).toBe('Type a number: FUEL scored in AUTO');
    expect(box.attrs.inputmode).toBe('numeric');
    expect(box.className).toBe('fs-count-input');
    expect(box.value).toBe('4');

    box.value = '1';
    box.fire('input');
    box.value = '12';
    box.fire('input');
    expect(commits).toEqual([]);

    box.fire('keydown', { key: 'Enter' });
    expect(commits).toEqual([12]);
    // The same number again (a blur right after Enter) is not a second commit.
    box.fire('blur');
    expect(commits).toEqual([12]);

    box.value = '130';
    box.fire('change');
    box.value = '5000';
    box.fire('blur');
    expect(commits).toEqual([12, 130, 999]);
    expect(box.value).toBe('999');

    box.value = 'abc';
    box.fire('blur');
    expect(box.value).toBe('999');
    expect(commits).toEqual([12, 130, 999]);
  });

  it('keeps a half-typed number through the 1 s and 2 s rebuilds, then keeps the focus after the commit', () => {
    let saved = 0;
    const p = page(
      () => saved,
      (n) => {
        saved = n;
      },
    );
    p.draw();
    const box = p.box();
    box.focus();
    box.value = '27';
    expect(countHeld(box as unknown as Element)).toBe(true);

    // Two polls while the number is not committed: no rebuild, and the number stays.
    expect(redraw(doc as unknown as Document, p.root, p.draw)).toBe(false);
    expect(redraw(doc as unknown as Document, p.root, p.draw)).toBe(false);
    expect(p.draws()).toBe(1);
    expect(p.box()).toBe(box);
    expect(box.value).toBe('27');

    // Enter commits; the next rebuild puts the focus and caret in the new box.
    box.selectionStart = 2;
    box.selectionEnd = 2;
    box.fire('keydown', { key: 'Enter' });
    expect(saved).toBe(27);
    expect(countHeld(box as unknown as Element)).toBe(false);
    expect(redraw(doc as unknown as Document, p.root, p.draw)).toBe(true);
    expect(p.draws()).toBe(2);
    expect(p.box()).not.toBe(box);
    expect(doc.activeElement).toBe(p.box());
    expect(p.box().value).toBe('27');
    expect([p.box().selectionStart, p.box().selectionEnd]).toEqual([2, 2]);
  });

  it('rebuilds as before when no count box has the focus', () => {
    const p = page(
      () => 3,
      () => {},
    );
    expect(redraw(doc as unknown as Document, p.root, p.draw)).toBe(true);
    expect(redraw(doc as unknown as Document, p.root, p.draw)).toBe(true);
    expect(p.draws()).toBe(2);
    expect(doc.activeElement).toBe(null);
  });

  it('is wired into the scorer tablet and the head referee panel, with the guard on both redraws', () => {
    for (const file of ['../score/scorer.js', '../ref/referee.js']) {
      const src = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(src, file).toContain("from '../shared/count.js'");
      expect(src, file).toMatch(/typedCount\(info\) \? countBox\(/);
    }
    // The head referee panel rebuilds through the guard, and first holds a rebuild under a finger or a keyboard (shared/guard.js).
    const referee = readFileSync(new URL('../ref/referee.js', import.meta.url), 'utf8');
    expect(referee).toMatch(/function render\(\) \{\s*(if \(guard\.busy\(\)\) \{[^}]*\}\s*)?(if \(!)?redraw\(document, app, draw\)/);
    // The scorer tablet draws in place: a box that is focused or holds an uncommitted number keeps it.
    const scorer = readFileSync(new URL('../score/scorer.js', import.meta.url), 'utf8');
    expect(scorer).toMatch(/document\.activeElement === box \|\| countHeld\(box\)/);
  });
});
