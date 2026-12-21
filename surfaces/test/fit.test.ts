/**
 * Three five-digit FRC teams a side fit the pit deck and the audience plates
 * at 1920 x 1080 (audit medium 41), and the Starts column holds a time or a
 * state with no label beside it (audit 19 and 35).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => readFileSync(new URL(rel, new URL('..', import.meta.url)), 'utf8');
const px = (css: string, selector: string) => {
  const m = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{\\s*width:\\s*calc\\((\\d+) \\* var\\(--px\\)\\)`).exec(css);
  return Number(m?.[1]);
};

describe('pit deck at 1920', () => {
  const pit = read('pit/pit.css');
  const body = 1920 - 2 * 48;
  const match = px(pit, '#deck-table col.c-match');
  const time = px(pit, '#deck-table col.c-time');
  const side = (body - match - time) / 2 - 32;
  const mono = 0.6;

  it('fits two five-digit teams at 64 px and three at 48 px', () => {
    expect(2 * 5 * mono * 64 + 0.4 * 64).toBeLessThanOrEqual(side);
    expect(3 * 5 * mono * 48 + 2 * 0.4 * 48).toBeLessThanOrEqual(side);
    expect(pit).toMatch(/\.board td\.teams\[data-count='3'\]\s*\{\s*font-size:\s*var\(--d-secondary\)/);
    expect(pit).toMatch(/\.board td\.teams \.tn \+ \.tn\s*\{\s*margin-left:\s*0\.4em/);
  });

  it('fits a clock time at 64 px in the Starts column', () => {
    expect('12:45 PM'.length * mono * 64 + 32).toBeLessThanOrEqual(time);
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
