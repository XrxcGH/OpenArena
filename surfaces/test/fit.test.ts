/**
 * Three five-digit FRC teams a side fit the pit schedule and the audience
 * plates at 1920 x 1080 (audit medium 41), and the Starts column holds a
 * short time with no label beside it (audit 19 and 35).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { rules } from './css.js';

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

describe('pit playoff alliances at 1920', () => {
  const pit = read('pit/pit.css');
  const pct = (selector: string) => Number(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{\\s*width:\\s*(\\d+)%`).exec(pit)?.[1]) / 100;
  const column = (1920 - 2 * 48 - 40) / 2.1;
  const mono = 0.6;

  it('carries the alliance in the side bar, "A1" with two teams and the number alone with three', () => {
    expect(pit).toMatch(/\.pit \.tbl \.sd\[data-alliance\]::before \{ content: attr\(data-alliance\); \}/);
    expect(pit).toMatch(/#sched-table\[data-teams='3'\] \.sd\[data-alliance\]::before \{ content: attr\(data-alliance-n\);/);
    expect(pit).toMatch(/\.pit \.mini-score \.chipbar\[data-alliance\]::before \{ content: attr\(data-alliance\); \}/);
    expect(read('pit/pit.js')).toMatch(/'data-alliance': alliance === null \? undefined : allianceTag\(alliance\)/);
  });

  it('fits "A1" and two five-digit teams at 28 px, and the number and three teams at 28 px', () => {
    const two = (column * (1 - pct('#sched-table col.c-match') - pct('#sched-table col.c-time'))) / 2;
    // Chip ("A1" and 5 px each side), two 8 px gaps, two numbers with a 0.3 em space, 12 px padding each side.
    expect(2 * mono * 28 + 10 + 2 * 8 + 2 * 5 * mono * 28 + 0.3 * 28 + 24).toBeLessThanOrEqual(two);
    const three = (column * (1 - pct("#sched-table[data-teams='3'] col.c-match") - pct("#sched-table[data-teams='3'] col.c-time"))) / 2;
    // Chip (one digit and 2 px each side), three 5 px gaps, three numbers, 3 px padding each side.
    expect(mono * 28 + 4 + 3 * 5 + 3 * 5 * mono * 28 + 6).toBeLessThanOrEqual(three);
  });

  it('fits the now strip with two three-digit scores, the chips, and the clock', () => {
    expect(pit).toMatch(/\.pit \.nowcard \.nr \{[^}]*gap:\s*calc\(16 \* var\(--px\)\)/);
    expect(pit).toMatch(/\.pit \.mini-score \{[^}]*gap:\s*calc\(10 \* var\(--px\)\)/);
  });
});

describe('a status card at 1920 by 1080', () => {
  const display = read('display/display.css');

  it('keeps the return time on one line, and four lines of a long message above it', () => {
    const px = Number(/\.arena \.card-return \{[^}]*font-size: calc\((\d+) \* var\(--px\)\)[^}]*white-space: nowrap/.exec(display)?.[1]);
    expect('Back at 11:45 PM'.length * 0.6 * px).toBeLessThanOrEqual(1920 - 2 * 48);
    expect(display).toMatch(/\.arena \.card-message\[data-long\] \{ font-size: var\(--d-title\)/);
    // The label, the message at 88 px, and the return time with two gaps, inside the margins, the head, and the foot.
    expect(36 * 1.3 + 4 * 88 * 1.05 + px + 2 * 24).toBeLessThanOrEqual(1080 - 2 * 48 - 96 - 56);
  });

  it('takes two lines for a long message in the line under a match, and never shortens the return time', () => {
    expect(display).toMatch(/\.sayswhy\[data-card\]\[data-long\] b \{[^}]*white-space: normal;[^}]*-webkit-line-clamp: 2/);
    expect(display).toMatch(/\.sayswhy\[data-card\] span \{ flex: none; \}/);
  });
});

describe('the pit now strip at 1920', () => {
  it('fits the last result that a disqualification decided on one line', () => {
    const pit = read('pit/pit.css');
    const track = Number(/\.pit \.nowcard\[data-kind='last'\] \.nl \{ letter-spacing: ([\d.]+)em; \}/.exec(pit)?.[1]);
    const card = ((1920 - 2 * 48 - 40) * 1.1) / 2.1 - 2 * 28;
    expect('LAST RESULT \u00b7 BLUE WINS BY DISQUALIFICATION'.length * (0.6 + track) * 28).toBeLessThanOrEqual(card);
  });
});

describe('the station timer at 1920 by 1080 with the Reconnecting band up', () => {
  const surface = read('shared/surface.css');
  const band = rules(read('timer/timer.css')).filter(([selector]) => selector.includes('#reconnect:not(.fs-hidden)'));
  /** The declarations of the band rule whose selector ends with `end`. */
  const under = (end: string) => band.filter(([selector]) => selector.endsWith(end)).map(([, d]) => d).join(';');
  const plate = under("[data-state='lost'])");
  const word = under('.timer-word');
  /** A size from surface.css, in px at 1920 by 1080. */
  const size = (name: string) => Number(new RegExp(`${name}:\\s*calc\\((\\d+) \\* var\\(--px\\)\\)`).exec(surface)?.[1]);

  it('fits the word, the clock, and its label between the station chip and the sentence', () => {
    const margin = size('--d-margin');
    const extra = Number(/padding-bottom:\s*calc\(var\(--d-margin\) \+ (\d+) \* var\(--px\)\)/.exec(plate)?.[1]);
    // Measured in a browser: the station chip's row, the two-line sentence, and the rail, with three 28 px gaps.
    const middle = 1080 - margin - (margin + extra) - 164 - 125 - 68 - 3 * 28;
    const clock = Number(/font-size:\s*calc\((\d+) \* var\(--px\)\)/.exec(under('.timer-clock'))?.[1] ?? size('--t-clock'));
    const hero = size(/font-size:\s*(?:min\()?var\((--d-[a-z]+)\)/.exec(word)?.[1] ?? '--d-hero');
    // The clock's line is 0.9 of its size, the label's about 42 px, with two 8 px gaps.
    expect(hero + 8 + 0.9 * clock + 8 + 42).toBeLessThanOrEqual(middle);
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

describe('the test card', () => {
  const html = read('testcard/index.html');
  const css = read('testcard/testcard.css');
  const surface = read('shared/surface.css');
  const token = (text: string, name: string) => new RegExp(`${name}:\\s*(calc\\(\\d+ \\* var\\(--px\\)\\))`).exec(text)?.[1];

  it('draws the arena frame as labeled guides: the 48 px margin, the 96 px header, and the 56 px foot', () => {
    for (const id of ['arena', 'arena-head', 'arena-foot']) expect(html).toMatch(new RegExp(`<div id="${id}" class="guide"><span class="guide-label">[^<]+</span></div>`));
    for (const name of ['--d-margin', '--a-head', '--a-foot']) expect(token(css, name), name).toBe(token(surface, name));
    expect(css).toMatch(/\.guide \{[^}]*border:\s*2px dashed/);
  });

  it('samples venue type at the sizes the match screens use', () => {
    for (const name of ['--a-score', '--d-clock', '--d-title']) expect(token(css, name), name).toBe(token(surface, name));
    expect(token(css, '--a-score')).toBe('calc(280 * var(--px))');
    expect(token(css, '--d-clock')).toBe('calc(200 * var(--px))');
    expect(token(css, '--d-title')).toBe('calc(88 * var(--px))');
    for (const cls of ['score', 'clock', 'title']) expect(html).toMatch(new RegExp(`<figure class="sample ${cls}">[\\s\\S]*?<figcaption>[^<]+</figcaption>`));
  });

  it('keeps the card flat, on the theme surface', () => {
    expect(css).not.toMatch(/gradient\(|box-shadow|paper-grain/);
    expect(css).toMatch(/body \{[^}]*background:\s*var\(--theme-surface\)/);
  });
});
