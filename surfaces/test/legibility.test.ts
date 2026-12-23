/**
 * Legibility checks for the display surfaces, run on the theme and CSS
 * files: text contrast, the venue type floor, no blinking or flashing, no
 * pure black or white as visible UI, and alliance colors kept for alliances.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { eventTheme, themeTokens } from './css.js';

const root = new URL('..', import.meta.url);
const rootPath = fileURLToPath(root);
const read = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Custom properties declared in a CSS text, last one wins. */
function vars(css: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}

function rgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`not a 6-digit hex color: ${hex}`);
  const n = Number.parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

// The tablets run in the default theme, Iris dark; the light block must not stand in for it.
const tokens = themeTokens(read('shared/brand/tokens.css'), 'dark');
const VENUE_CSS = ['shared/surface.css', 'display/display.css', 'display/playoffs.css', 'timer/timer.css', 'pit/pit.css'];

describe.each(['iris', 'graphite'] as const)('theme contrast, %s (all text on venue surfaces at 4.5:1 or more)', (name) => {
  const theme = eventTheme(read('shared/brand/theme.css'), name);
  const pairs: Array<[string, string, string]> = [
    ['ink on surface', '--theme-ink', '--theme-surface'],
    ['ink on plates', '--theme-ink', '--theme-surface-alt'],
    ['muted ink on surface', '--theme-ink-muted', '--theme-surface'],
    ['muted ink on plates', '--theme-ink-muted', '--theme-surface-alt'],
    ['accent ink on accent fill', '--theme-accent-ink', '--theme-accent-fill'],
    ['accent on surface', '--theme-accent', '--theme-surface'],
    ['ink on the stop plate', '--theme-ink', '--plate-stop'],
    ['ink on the ready plate', '--theme-ink', '--plate-ready'],
    ['emergency ink on its fill', '--emergency-ink', '--emergency-fill'],
    ['warning ink on its fill', '--plate-warn-ink', '--plate-warn'],
    ['plate ink on station plates', '--plate-ink', '--theme-surface-alt'],
    ['plate ink on the ready plate', '--plate-ink', '--plate-ready'],
    ['plate ink on the stop plate', '--plate-ink', '--plate-stop'],
    ['ink on the red wash', '--theme-ink', '--red-wash'],
    ['ink on the blue wash', '--theme-ink', '--blue-wash'],
    ['muted ink on the red wash', '--theme-ink-muted', '--red-wash'],
    ['muted ink on the blue wash', '--theme-ink-muted', '--blue-wash'],
  ];
  for (const [name, fg, bg] of pairs) {
    it(name, () => {
      expect(contrast(theme[fg]!, theme[bg]!)).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('keeps the fixed alliance colors', () => {
    expect(theme['--alliance-red']).toBe('#ed1c24');
    expect(theme['--alliance-blue']).toBe('#0066b3');
  });
});

describe('tablet token contrast', () => {
  for (const [fg, bg] of [
    ['--text', '--bg'],
    ['--text', '--panel'],
    ['--muted', '--panel'],
    ['--btn-primary-text', '--btn-primary-bg'],
    ['--card-head-text', '--card-head-bg'],
    ['--on-stop', '--stop-btn'],
    ['--on-warn', '--warn-btn'],
  ] as const) {
    it(`${fg} on ${bg}`, () => {
      expect(contrast(tokens[fg]!, tokens[bg]!)).toBeGreaterThanOrEqual(4.5);
    });
  }
});

describe('venue type floor', () => {
  const base = vars(read('shared/surface.css'));
  const px = (name: string) => Number(/calc\((\d+) \* var\(--px\)\)/.exec(base[name] ?? '')?.[1] ?? NaN);

  it('sets primary text at 64 px at 1080 or larger', () => {
    expect(px('--d-primary')).toBeGreaterThanOrEqual(64);
    for (const name of ['--d-score', '--d-clock', '--d-hero', '--d-title', '--a-score', '--a-score-final', '--t-clock']) expect(px(name)).toBeGreaterThan(64);
  });

  it('sets the pit dense tier at 40 px cells in 46 px rows, for the pit only', () => {
    expect([px('--pit-text'), px('--pit-row'), px('--pit-dim'), px('--pit-head')]).toEqual([40, 46, 36, 28]);
    for (const file of ['shared/surface.css', 'display/display.css', 'timer/timer.css']) expect(read(file).replace(/^\s*--pit-[a-z]+:.*$/gm, ''), file).not.toMatch(/var\(--pit-/);
  });

  it('uses the primary size or larger for the lines a reader needs', () => {
    const css = VENUE_CSS.map(read).join('\n');
    const rule = (selector: string) => {
      const m = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css);
      return m?.[1] ?? '';
    };
    for (const selector of ['.fs-standby p', '.says', '.board td', '.fs-emergency-message', '.timer-sub', '.team-number']) {
      expect(rule(selector), selector).toMatch(/font-size:\s*var\(--d-(primary|hero|title|score|clock)\)/);
    }
  });

  it('never sets venue text below the fine size', () => {
    for (const file of VENUE_CSS) {
      for (const m of read(file).matchAll(/font-size:\s*([^;]+);/g)) {
        const value = m[1]!.trim();
        const tok = /^var\(--d-([a-z]+)\)$/.exec(value);
        // The match surface sizes (--a-score, --t-clock, the pit tier): declared at 28 px or more.
        const named = /^var\((--(?:a|t|pit)-[a-z-]+)\)$/.exec(value);
        // A word fitted to its room: --word never goes below the fine size (checked below).
        const fitted = /^min\(var\(--d-([a-z]+)\), var\(--word\)\)$/.exec(value);
        const calc = /^calc\((\d+) \* var\(--px\)\)$/.exec(value);
        const namedOk = named !== null && /^calc\((\d+) \* var\(--px\)\)$/.test(base[named[1]!] ?? '') && px(named[1]!) >= 28;
        expect(tok !== null || namedOk || fitted !== null || (calc !== null && Number(calc[1]) >= 28), `${file}: ${value}`).toBe(true);
      }
      for (const m of read(file).matchAll(/--word:\s*([^;]+);/g)) expect(m[1], file).toMatch(/^max\(var\(--d-fine\), /);
    }
  });
});

describe('nothing blinks or flashes on venue surfaces', () => {
  it('has no animations, only short fades', () => {
    for (const file of VENUE_CSS) {
      const css = read(file);
      expect(css, file).not.toMatch(/@keyframes|animation\s*:|text-decoration:\s*blink/);
      for (const m of css.matchAll(/transition:\s*([^;]+);/g)) expect(m[1], file).toMatch(/^opacity /);
    }
  });
});

describe('colors', () => {
  it('uses no pure black or pure white as visible UI outside the test card', () => {
    const files = [...VENUE_CSS, 'shared/brand/theme.css', 'shared/tablet.css', 'front/front.css'];
    for (const file of files) {
      const lines = stripComments(read(file)).split('\n');
      for (const line of lines) {
        if (/--luma-key/.test(line)) continue;
        expect(line, file).not.toMatch(/#000000\b|#000\b|#ffffff\b|#fff\b|[:\s](black|white)\s*[;!)]/i);
      }
    }
  });

  it('keeps hex values out of page CSS', () => {
    for (const file of [...VENUE_CSS, 'shared/tablet.css', 'ref/ref.css', 'front/front.css']) expect(read(file), file).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  });

  it('uses alliance colors only through the side marker', () => {
    for (const file of VENUE_CSS) {
      for (const line of read(file).split('\n')) {
        if (/var\(--alliance-(red|blue)\)/.test(line)) expect(line, file).toMatch(/\[data-side='(red|blue)'\]/);
      }
    }
  });
});

describe('tablet touch targets and the bands under the bar', () => {
  const tablet = stripComments(read('shared/tablet.css'));
  const work = stripComments(read('shared/work.css'));
  const pages = ['ref/ref.css', 'score/score.css'].map((f) => [f, stripComments(read(f))] as const);
  const block = (css: string, sel: string) => new RegExp(`(?:^|\\n|\\})\\s*${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  const px = (v: string) => Number(/^(\d+)px$/.exec(v.trim())?.[1] ?? NaN);

  it('makes every generic control on a tablet at least 48 px', () => {
    const t = vars(block(tablet, 'body.tablet'));
    expect(px(t['--target-touch'] ?? '')).toBeGreaterThanOrEqual(48);
    // The work controls fall back to the touch token, so they reach 48 on both tablets.
    expect(block(work, '.fs-work button, .fs-signin button, .fs-work select, .fs-signin select, .fs-work input, .fs-signin input')).toMatch(/min-height:\s*var\(--target-touch\)/);
    // No page sets a control below 48 px.
    for (const [file, css] of pages) {
      for (const m of css.matchAll(/([^{}]*(?:button|select|input)[^{}]*)\{([^}]*)\}/g)) {
        const h = /min-height:\s*(\d+)px/.exec(m[2]!);
        if (h) expect(Number(h[1]), `${file}: ${m[1]!.trim()}`).toBeGreaterThanOrEqual(48);
      }
    }
  });

  it('sticks the emergency band right under the bar on both tablets, from one height', () => {
    const t = vars(block(tablet, 'body.tablet'));
    expect(px(t['--tb-bar-h'] ?? '')).toBe(60);
    expect(block(tablet, '.tb-bar')).toMatch(/min-height:\s*var\(--tb-bar-h\)/);
    expect(block(tablet, 'body.tablet .fs-emergency')).toMatch(/top:\s*var\(--tb-bar-h\)/);
    // Neither page sets its own bar height or band offset, so the two cannot drift apart.
    for (const [file, css] of pages) {
      expect(css, file).not.toMatch(/\.tb-bar\s*\{[^}]*min-height/);
      expect(css, file).not.toMatch(/\.fs-emergency\s*\{[^}]*top:/);
    }
  });
});

describe('surface files', () => {
  const dirs = readdirSync(rootPath).filter((d) => statSync(join(rootPath, d)).isDirectory() && !['test', 'shared', 'node_modules'].includes(d));

  it('every page loads its own files from this origin and says why while it connects', () => {
    expect(dirs.length).toBeGreaterThanOrEqual(7);
    for (const dir of dirs) {
      const html = read(`${dir}/index.html`);
      expect(html, dir).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
      expect(html, dir).not.toMatch(/https?:\/\//);
      for (const m of html.matchAll(/(?:href|src)="\/s\/([^"]+)"/g)) {
        expect(() => statSync(new URL(m[1]!, root)), `${dir} links ${m[1]}`).not.toThrow();
      }
      if (dir !== 'testcard' && dir !== 'front') {
        expect(html, dir).toMatch(/id="emergency"[^>]*role="alert"/);
        expect(html, dir).toMatch(/Connecting to OpenArena\./);
      }
    }
  });

  it('writes no dashes and no hard-coded Winner in surface code', () => {
    const files: string[] = [];
    const walk = (rel: string) => {
      for (const name of readdirSync(new URL(rel, root))) {
        const path = `${rel}${name}`;
        if (name === 'fonts' || name === 'test' || name === 'node_modules') continue;
        if (statSync(new URL(path, root)).isDirectory()) walk(`${path}/`);
        else if (/\.(js|html|css)$/.test(name)) files.push(path);
      }
    };
    walk('');
    expect(files.length).toBeGreaterThan(15);
    for (const file of files) {
      const text = read(file);
      expect(text, file).not.toMatch(/[\u2013\u2014]/);
      // The model alone decides when a result may say Winner; CSS only styles the plate it marks.
      if (file !== 'shared/model.js' && !file.endsWith('.css')) expect(text, file).not.toMatch(/'Winner'|"Winner"|>Winner</);
    }
  });
});
