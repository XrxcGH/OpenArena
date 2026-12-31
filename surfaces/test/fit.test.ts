/** The test card draws the frame and the type of the match screens at their real sizes. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => readFileSync(new URL(rel, new URL('..', import.meta.url)), 'utf8');

describe('the test card', () => {
  const html = read('testcard/index.html');
  const css = read('testcard/testcard.css');
  const surface = read('shared/surface.css');
  const token = (text: string, name: string) => new RegExp(`${name}:\\s*(calc\\(\\d+ \\* var\\(--px\\)\\))`).exec(text)?.[1];

  it('draws the arena frame as labeled guides: the 48 px margin, the 84 px header, and the 96 px foot', () => {
    for (const id of ['arena', 'arena-head', 'arena-foot']) expect(html).toMatch(new RegExp(`<div id="${id}" class="guide"><span class="guide-label">[^<]+</span></div>`));
    for (const name of ['--d-margin', '--a-head', '--a-foot']) expect(token(css, name), name).toBe(token(surface, name));
    expect(css).toMatch(/\.guide \{[^}]*border:\s*2px dashed/);
    expect(css).toContain('#sweep-label { bottom: calc(var(--a-bottom) + var(--a-foot) + 6px); }');
  });

  it('samples venue type at the sizes the match screens use', () => {
    for (const name of ['--a-score', '--d-clock', '--d-title']) expect(token(css, name), name).toBe(token(surface, name));
    expect(token(css, '--a-score')).toBe('calc(246 * var(--px))');
    expect(token(css, '--d-clock')).toBe('calc(200 * var(--px))');
    expect(token(css, '--d-title')).toBe('calc(88 * var(--px))');
    for (const cls of ['score', 'clock', 'title']) expect(html).toMatch(new RegExp(`<figure class="sample ${cls}">[\\s\\S]*?<figcaption>[^<]+</figcaption>`));
  });

  it('keeps the card flat, on the theme surface', () => {
    expect(css).not.toMatch(/gradient\(|box-shadow|paper-grain/);
    expect(css).toMatch(/body \{[^}]*background:\s*var\(--theme-surface\)/);
  });
});
