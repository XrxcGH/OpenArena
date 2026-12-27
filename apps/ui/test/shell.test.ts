// The title bar's narrow-width ladder, the UI scale steps, the status words, and the nav sections.
// The ladder and scale cases are ported from Kinetic's tests (Apache-2.0, Copyright 2026 Eric Dean).
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { fitCenter, titlebarLayout, type TitlebarInput, type TitlebarLayout } from '../src/shell/titlebarLayout.js';
import { UI_SCALES, nearestUiScale, stepUiScale } from '../src/lib/uiScale.js';
import { Icon } from '../src/shell/icons.js';
import { coreStatus, fieldWord } from '../src/shell/status.js';
import { HOME_PAGE, PAGES, PAGE_SECTIONS } from '../src/pages/index.js';

/** Four segments: OpenArena 60, page 90, event 140 (ellipsized 100), mode 160 (ellipsized 110). */
const base = { reserve: 138, leftW: 290, menuBtnW: 110, actionsW: [190, 80] as [number, number], segW: [60, 90, 140, 160], segMinW: [60, 90, 100, 110] };

function expectCentered(input: TitlebarInput, out: TitlebarLayout): void {
  const gap = input.gap ?? 16;
  const used = out.level >= 2 ? input.actionsW[1] : input.actionsW[0];
  const left = out.level === 4 ? input.menuBtnW : input.leftW;
  let c = 0;
  for (let k = 0; k < out.count; k++) c += out.ellipsize.includes(k) ? input.segMinW[k]! : input.segW[k]!;
  if (!out.count) return;
  expect(input.width / 2 - c / 2).toBeGreaterThanOrEqual(left + gap - 0.5);
  expect(input.width / 2 + c / 2).toBeLessThanOrEqual(input.width - input.reserve - used - gap + 0.5);
}

describe('title bar layout', () => {
  it('shows every segment in a wide window', () => {
    const i = { ...base, width: 1920 };
    const out = titlebarLayout(i);
    expect(out).toEqual({ level: 0, count: 4, ellipsize: [] });
    expectCentered(i, out);
  });

  it('shortens, then drops, segments from the last one back', () => {
    const room = (w: number) => 2 * Math.min(w / 2 - 290 - 16, w / 2 - (138 + 190) - 16);
    const widthFor = (c: number) => {
      for (let w = 600; w < 4000; w++) if (room(w) >= c) return w;
      throw new Error('no width');
    };
    expect(titlebarLayout({ ...base, width: widthFor(400) })).toEqual({ level: 1, count: 4, ellipsize: [3] });
    expect(titlebarLayout({ ...base, width: widthFor(290) })).toEqual({ level: 1, count: 3, ellipsize: [] });
    expect(titlebarLayout({ ...base, width: widthFor(250) })).toEqual({ level: 1, count: 3, ellipsize: [2] });
    expect(titlebarLayout({ ...base, width: widthFor(150) })).toEqual({ level: 1, count: 2, ellipsize: [] });
    expect(titlebarLayout({ ...base, width: widthFor(60) })).toEqual({ level: 1, count: 1, ellipsize: [] });
  });

  it('hides the center at level 3 and folds the menus at level 4', () => {
    expect(titlebarLayout({ ...base, width: 560 })).toEqual({ level: 3, count: 0, ellipsize: [] });
    expect(titlebarLayout({ ...base, width: 520 }).level).toBe(4);
  });

  it('never hides the center while the actions are labeled, and always stays centered', () => {
    for (let w = 300; w <= 2600; w += 7) {
      for (const actionsW of [[190, 80], [100, 44], [0, 0]] as Array<[number, number]>) {
        const i = { ...base, width: w, actionsW };
        const out = titlebarLayout(i);
        if (out.level <= 1) expect(out.count).toBeGreaterThanOrEqual(1);
        if (out.level === 3) expect(out.count).toBe(0);
        expectCentered(i, out);
      }
    }
  });

  it('drops a segment that cannot shrink at once', () => {
    expect(fitCenter(500, [], [])).toEqual({ count: 0, ellipsize: [] });
    expect(fitCenter(180, [60, 90, 140], [60, 90, 140])).toEqual({ count: 2, ellipsize: [] });
    expect(fitCenter(50, [60, 90], [60, 90])).toEqual({ count: 0, ellipsize: [] });
  });
});

describe('UI scale', () => {
  it('steps through 90 to 150 percent and clamps at both ends', () => {
    expect([...UI_SCALES]).toEqual([0.9, 1, 1.1, 1.25, 1.5]);
    expect(stepUiScale(1, 1)).toBe(1.1);
    expect(stepUiScale(1.5, 1)).toBe(1.5);
    expect(stepUiScale(1, -1)).toBe(0.9);
    expect(stepUiScale(0.9, -1)).toBe(0.9);
    expect(stepUiScale(1.2, 1)).toBe(1.25);
    expect(stepUiScale(1.2, -1)).toBe(1.1);
    expect(stepUiScale(Number.NaN, 1)).toBe(1.1);
    expect(nearestUiScale(Number.POSITIVE_INFINITY)).toBe(1);
  });
});

describe('status words', () => {
  it('say a noun, a colon, and a lowercase state, with an icon', () => {
    const words = [fieldWord('live'), fieldWord('connecting'), fieldWord('stale'), fieldWord('failed'), fieldWord('absent'), fieldWord('off'), coreStatus('up'), coreStatus('down'), coreStatus('connecting')];
    for (const w of words) {
      expect(w.text).toMatch(/^(Field|OpenArena): [a-z]/);
      expect(renderToString(Icon({ name: w.icon })), w.icon).toContain('d="M');
    }
    expect(fieldWord('live')).toMatchObject({ tone: 'ok', text: 'Field: connected' });
    expect(fieldWord('failed')).toMatchObject({ tone: 'err', text: 'Field: disconnected' });
    expect(fieldWord('stale')).toMatchObject({ tone: 'warn', text: 'Field: reconnecting' });
  });
});

describe('side menu', () => {
  it('orders the menu Setup, Run, Reports, Help, and opens on the Overview', () => {
    expect([...PAGE_SECTIONS]).toEqual(['Setup', 'Run', 'Reports', 'Help']);
    for (const s of PAGE_SECTIONS) expect(PAGES.some((p) => p.section === s)).toBe(true);
    expect(PAGES.some((p) => p.id === HOME_PAGE)).toBe(true);
    expect(PAGES.find((p) => p.id === 'about')?.section).toBe('Help');
  });
});
