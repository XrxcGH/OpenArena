import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STANDBY_PAGE, TITLEBAR_COLORS, TITLEBAR_HEIGHT, WINDOW_BACKGROUND, readColors, standbyQuery, type Colors } from '../src/titlebar.js';

const surfaces = join(__dirname, '..', '..', '..', 'surfaces');
const tokens = readFileSync(join(surfaces, 'shared', 'brand', 'tokens.css'), 'utf8');

/** The blocks that apply to a color theme and mode, in cascade order (see tokens.css). */
function blocks(theme: 'dark' | 'light', colors: Colors): string[] {
  const heads = [/^:root\s*\{/m, /^:root,\s*:root\[data-theme='dark'\]\s*\{/m];
  if (theme === 'light') heads.push(/^:root\[data-theme='light'\]\s*\{/m);
  if (colors === 'graphite') heads.push(/^:root\[data-colors='graphite'\]\s*\{/m);
  if (colors === 'graphite' && theme === 'light') heads.push(/^:root\[data-colors='graphite'\]\[data-theme='light'\]\s*\{/m);
  return heads.map((head) => {
    const m = head.exec(tokens);
    if (!m) throw new Error(`no block for ${head}`);
    const start = tokens.indexOf('{', m.index) + 1;
    return tokens.slice(start, tokens.indexOf('}', start));
  });
}

/** The value of a token for a color theme and mode: the last block that sets it wins. */
function token(name: string, theme: 'dark' | 'light', colors: Colors = 'iris'): string {
  let value: string | undefined;
  for (const block of blocks(theme, colors)) {
    const m = new RegExp(`--${name}:\\s*([^;]+);`).exec(block);
    if (m) value = m[1]!.trim().toLowerCase();
  }
  if (!value) throw new Error(`token ${name} not found for ${colors} ${theme}`);
  return value;
}

describe('title bar colors', () => {
  it.each([
    ['iris', 'dark'],
    ['iris', 'light'],
    ['graphite', 'dark'],
    ['graphite', 'light'],
  ] as const)('match the brand tokens in %s %s', (colors, theme) => {
    expect(TITLEBAR_COLORS[colors][theme].color).toBe(token('titlebar-bg', theme, colors));
    expect(TITLEBAR_COLORS[colors][theme].symbolColor).toBe(token('titlebar-text', theme, colors));
    expect(WINDOW_BACKGROUND[colors][theme]).toBe(token('bg', theme, colors));
    expect(TITLEBAR_HEIGHT).toBe(Number.parseInt(token('titlebar-h', 'dark'), 10));
  });

  it('paints Iris before the UI loads, and Graphite or Paper when Graphite is picked', () => {
    expect(WINDOW_BACKGROUND.iris).toEqual({ dark: '#15101f', light: '#f6f2fb' });
    expect(WINDOW_BACKGROUND.graphite.dark).toBe(token('graphite', 'dark'));
    expect(WINDOW_BACKGROUND.graphite.light).toBe(token('paper', 'dark'));
    expect(readColors('graphite')).toBe('graphite');
    for (const other of ['iris', undefined, 'purple', 1]) expect(readColors(other)).toBe('iris');
  });

  it('passes the standby text and theme in the query, never as markup', () => {
    expect(standbyQuery('Port <8720> in use', 'Pick "another"', 'light')).toEqual({ title: 'Port <8720> in use', body: 'Pick "another"', theme: 'light', colors: 'iris' });
    expect(standbyQuery('Restarting the OpenArena core.', 'A few seconds.', 'dark', 'busy', 'graphite')).toMatchObject({ colors: 'graphite' });
    expect(standbyQuery('Starting OpenArena.', 'The core is starting.', 'dark', 'boot')).toMatchObject({ boot: '1' });
    expect(standbyQuery('OpenArena could not start.', 'Port 8720 is in use.', 'dark', 'done')).toMatchObject({ done: '1' });
    expect(standbyQuery('Restarting the OpenArena core.', 'A few seconds.', 'dark')).not.toHaveProperty('done');
    const script = readFileSync(join(surfaces, 'shared', 'standby.js'), 'utf8');
    expect(script).toContain('textContent');
    expect(script).not.toContain('innerHTML');
  });
});

describe('standby page', () => {
  const html = readFileSync(join(surfaces, ...STANDBY_PAGE), 'utf8');
  const fonts = readFileSync(join(surfaces, 'shared', 'brand', 'fonts.css'), 'utf8');

  it('loads the bundled brand fonts and the tokens, from files beside it', () => {
    expect(html).toContain('href="./brand/fonts.css"');
    expect(html).toContain('href="./brand/tokens.css"');
    for (const family of ['Archivo', 'Inter', 'Spline Sans Mono']) expect(fonts).toMatch(new RegExp(`@font-face \\{\\s*font-family: '${family}'`));
    for (const m of html.matchAll(/href="\.\/([^"]+)"/g)) expect(() => readFileSync(join(surfaces, 'shared', m[1]!)), m[1]).not.toThrow();
    expect(html).not.toMatch(/https?:\/\//);
  });

  it('draws in the brand families, never a system stack first', () => {
    expect(html).not.toMatch(/font-family:\s*['"]?(Segoe UI|Consolas|system-ui)/);
    expect(html).toMatch(/\.bar \{[^}]*font-family: var\(--font-head\); font-size: 13px; font-weight: 700;/);
    expect(html).toMatch(/h1 \{[^}]*font-family: var\(--font-head\); font-size: 22px; font-weight: 700;/);
  });

  it('draws the OpenArena mark as the loader and the credit on the bottom edge, with no Groundwork mark (guide 3.3, 7.1)', () => {
    for (const d of ['M5,32 V5 H32', 'M68,5 H95 V32', 'M95,68 V95 H68', 'M32,95 H5 V68']) expect(html).toContain(`d="${d}"`);
    expect(html).toMatch(/\.oa-mark \{[^}]*width: 64px; height: 64px;/);
    // The four brackets ease in and out together around the center (scale 1.25 to 1, 1.6s); the square stays still.
    expect(html).toMatch(/\.oa-mark \.corners \{[^}]*transform-origin: 50% 50%;[^}]*animation: oa-converge 1\.6s ease-in-out infinite;/);
    expect(html).toMatch(/@keyframes oa-converge \{ 0%, 100% \{ transform: scale\(1\.25\); \} 50% \{ transform: scale\(1\); \} \}/);
    expect(html).toContain('<g class="corners"');
    expect(html).not.toMatch(/\.oa-mark rect \{[^}]*animation/);
    expect(html).toContain('>OpenArena by Groundwork Robotics</footer>');
    expect(html).toMatch(/\.credit \{[^}]*bottom: 24px;[^}]*text-align: center; font-family: var\(--font-ui\); font-size: 12px;[^}]*color: var\(--muted\);/);
    expect(html).not.toContain('GROUNDWORK ROBOTICS PROJECT');
    for (const d of ['M50,18 V46', 'M5,46 H95', 'M20,64 H80', 'M35,82 H65']) expect(html).not.toContain(d);
  });

  it('stills the brackets under reduced motion and on a page that waits for the operator', () => {
    expect(html).toMatch(/@media \(prefers-reduced-motion: reduce\) \{ \.oa-mark \.corners \{ animation: none; \} \}/);
    expect(html).toMatch(/\.done \.oa-mark \.corners \{ animation: none; \}/);
  });

  it('runs no inline script', () => {
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
  });
});
