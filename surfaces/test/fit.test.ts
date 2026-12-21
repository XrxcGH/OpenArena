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
  it('lays three teams on one line each with the number at the primary size', () => {
    const css = read('display/display.css');
    expect(css).toMatch(/\.side-plate\[data-teams='3'\] \.team-number\s*\{\s*font-size:\s*var\(--d-primary\)/);
    expect(css).toMatch(/\.side-plate\[data-teams='3'\] \.team\s*\{\s*flex-direction:\s*row/);
    expect(read('shared/views.js')).toContain('el.dataset.teams = String(side.teams.length)');
  });
});
