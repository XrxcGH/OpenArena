import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TITLEBAR_COLORS, TITLEBAR_HEIGHT, WINDOW_BACKGROUND, standbyHtml } from '../src/titlebar.js';

const tokens = readFileSync(join(__dirname, '..', '..', '..', 'surfaces', 'shared', 'brand', 'tokens.css'), 'utf8');

/** The value of a token in the dark block (:root) or the light block. */
function token(name: string, theme: 'dark' | 'light'): string {
  const lightStart = tokens.indexOf("[data-theme='light']");
  const block = theme === 'dark' ? tokens.slice(0, lightStart) : tokens.slice(lightStart);
  const m = new RegExp(`--${name}:\\s*([^;]+);`).exec(block);
  if (!m) throw new Error(`token ${name} not found for ${theme}`);
  return m[1]!.trim().toLowerCase();
}

describe('title bar colors', () => {
  it.each(['dark', 'light'] as const)('match the brand tokens in the %s theme', (theme) => {
    expect(TITLEBAR_COLORS[theme].color).toBe(token('titlebar-bg', theme));
    expect(TITLEBAR_COLORS[theme].symbolColor).toBe(token('titlebar-text', theme));
    expect(TITLEBAR_HEIGHT).toBe(Number.parseInt(token('titlebar-h', 'dark'), 10));
  });

  it('paints Graphite or Paper before the UI loads', () => {
    expect(WINDOW_BACKGROUND.dark).toBe(token('graphite', 'dark'));
    expect(WINDOW_BACKGROUND.light).toBe(token('paper', 'dark'));
  });

  it('escapes standby text and carries the endorsement', () => {
    const html = standbyHtml('Port <8720> in use', 'Pick "another"', 'dark');
    expect(html).toContain('Port &lt;8720&gt; in use');
    expect(html).toContain('Pick &quot;another&quot;');
    expect(html).toContain('A GROUNDWORK ROBOTICS PROJECT');
  });
});
