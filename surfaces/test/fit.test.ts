/**
 * Three five-digit FRC teams a side fit the pit schedule and the audience
 * plates at 1920 x 1080 (audit medium 41), and the Starts column holds a
 * short time with no label beside it (audit 19 and 35).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => readFileSync(new URL(rel, new URL('..', import.meta.url)), 'utf8');

describe('pit schedule at 1920', () => {
  const pit = read('pit/pit.css');
  const pct = (selector: string) => {
    const m = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{\\s*width:\\s*(\\d+)%`).exec(pit);
    return Number(m?.[1]) / 100;
  };
  // The frame's 48 px margins, then rankings and schedule at 1.1 : 1 with a 40 px gap.
  const column = (1920 - 2 * 48 - 40) / 2.1;
  const mono = 0.6;

  it('fits two five-digit teams a side at 36 px behind the bar', () => {
    expect(pit).toMatch(/\.pit \.tbl \.sd \{[^}]*font-size:\s*var\(--pit-dim\)/);
    expect(pit).toMatch(/\.pit \.tbl \.sd \.sn \+ \.sn\s*\{\s*margin-left:\s*0\.3em/);
    const side = (column * (1 - pct('#sched-table col.c-match') - pct('#sched-table col.c-time'))) / 2;
    // Bar 10, gap 10, two numbers with a 10 px gap and a 0.3 em space, 12 px padding each side.
    expect(10 + 10 + 2 * 5 * mono * 36 + 10 + 0.3 * 36 + 24).toBeLessThanOrEqual(side);
  });

  it('fits three five-digit teams a side at 28 px when a side has three', () => {
    expect(pit).toMatch(/#sched-table\[data-teams='3'\] \.sd\s*\{\s*font-size:\s*var\(--pit-head\);\s*gap:\s*calc\(6 \* var\(--px\)\)/);
    const side = (column * (1 - pct("#sched-table[data-teams='3'] col.c-match") - pct("#sched-table[data-teams='3'] col.c-time"))) / 2;
    expect(10 + 3 * 6 + 3 * 5 * mono * 28 + 12).toBeLessThanOrEqual(side);
    expect(4 * mono * 40 + 12).toBeLessThanOrEqual(column * pct("#sched-table[data-teams='3'] col.c-match"));
  });

  it('fits a short clock time and a three-digit match in their columns', () => {
    expect('10:42'.length * mono * 40 + 24).toBeLessThanOrEqual(column * pct('#sched-table col.c-time'));
    expect('10:42'.length * mono * 40 + 12).toBeLessThanOrEqual(column * pct("#sched-table[data-teams='3'] col.c-time"));
    expect('Q100'.length * mono * 40 + 24).toBeLessThanOrEqual(column * pct('#sched-table col.c-match'));
  });
});

describe('audience plates', () => {
  it('lays three teams on one line each, the name column giving way first', () => {
    const css = read('shared/surface.css');
    expect(css).toMatch(/\.arena \.half\[data-teams='3'\] \.teams\s*\{\s*grid-template-columns:\s*auto auto minmax\(0, auto\)/);
    expect(css).toMatch(/\.arena \.nm\s*\{[^}]*text-overflow:\s*ellipsis/);
    expect(read('shared/views.js')).toContain('el.dataset.teams = String(side.teams.length)');
  });

  it('gives the display halves room for a two-digit team name beside its number', () => {
    const css = read('display/display.css');
    expect(css).toMatch(/\.arena \.stage:not\(\.final\)\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\) calc\(540 \* var\(--px\)\) minmax\(0, 1fr\)/);
    expect(css).toMatch(/\.arena \.stage:not\(\.final\) \.half \.teams\s*\{\s*column-gap:\s*calc\(12 \* var\(--px\)\)/);
  });
});
