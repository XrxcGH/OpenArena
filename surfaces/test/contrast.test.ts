/**
 * Legibility from the token files, recomputed on every run so a changed
 * value fails the build: the operator tokens the tablets and the desk share
 * (both themes), the Groundwork display theme and its fixed plate colors,
 * the theme's token file, touch targets, and corners.
 */
import { describe, expect, it } from 'vitest';
import { blockOf, contrast, eventTheme, over, parseColor, read, rules, rulesFor, stripComments, themeTokens, vars } from './css.js';

const TOKENS = read('shared/brand/tokens.css');
const SURFACES = ['--bg', '--bg-2', '--panel', '--panel-2', '--panel-hover'] as const;
/** The surfaces a soft fill sits on. Not --panel-hover: text on a hovered tint uses --text. */
const TINTED = ['--bg', '--bg-2', '--panel', '--panel-2'] as const;

/** The lowest ratio of `fg` across every operator surface. */
const lowest = (t: Record<string, string>, fg: string) => Math.min(...SURFACES.map((s) => contrast(t[fg]!, t[s]!)));

describe.each([
  ['iris', 'dark'],
  ['iris', 'light'],
  ['graphite', 'dark'],
  ['graphite', 'light'],
] as const)('operator tokens, %s %s', (colors, theme) => {
  const t = themeTokens(TOKENS, theme, colors);

  it('keeps text at 4.5:1 on every surface', () => {
    for (const fg of ['--text', '--text-2', '--muted', '--accent', '--go', '--stop', '--warn', '--info', '--red-ink', '--blue-ink']) {
      expect(lowest(t, fg), fg).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps control edges and the focus ring at 3:1 on every surface and on the field', () => {
    for (const fg of ['--border-input', '--focus']) {
      expect(lowest(t, fg), fg).toBeGreaterThanOrEqual(3);
      for (const bg of ['--field-bg', '--field-tile']) expect(contrast(t[fg]!, t[bg]!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps status text at 4.5:1 on its own soft fill over every surface it sits on', () => {
    for (const s of ['go', 'stop', 'warn', 'info']) {
      for (const base of TINTED) expect(contrast(t[`--${s}`]!, over(t[`--${s}-soft`]!, t[base]!)), `${s} over ${base}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps alliance chips at 4.5:1 on the bars and cards they sit on', () => {
    for (const base of ['--bg', '--bg-2', '--panel'] as const) {
      expect(contrast(t['--red-ink']!, over(t['--red-soft']!, t[base]!)), base).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t['--blue-ink']!, over(t['--blue-soft']!, t[base]!)), base).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t['--text']!, over(t['--accent-soft']!, t[base]!)), base).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps accent text and control edges readable on the accent tint over every surface it sits on', () => {
    for (const base of TINTED) {
      const tint = over(t['--accent-soft']!, t[base]!);
      expect(contrast(t['--accent']!, tint), base).toBeGreaterThanOrEqual(4.5);
      // Kinetic's Iris light control edge is 2.96:1 on the accent tint over the well (pinned below). No control edge
      // sits there: the tinted rows on the well are the nav's open page and menu items, which have no edge.
      if (colors === 'iris' && theme === 'light' && base === '--bg-2') continue;
      expect(contrast(t['--border-input']!, tint), base).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps button, card head, and tab labels at 4.5:1 on their fills', () => {
    const pairs: Array<[string, string]> = [
      ['--btn-primary-text', '--btn-primary-bg'],
      ['--btn-primary-text', '--btn-primary-hover'],
      ['--on-go', '--go-btn'],
      ['--on-go', '--go-btn-hover'],
      ['--on-stop', '--stop-btn'],
      ['--on-stop', '--stop-btn-hover'],
      ['--on-warn', '--warn-btn'],
      ['--on-warn', '--warn-btn-hover'],
      ['--card-head-text', '--card-head-bg'],
      ['--card-head-text', '--card-head-bg-active'],
      ['--tab-text', '--tabstrip-bg'],
      ['--tab-active-text', '--tab-active-bg'],
      ['--accent-text', '--accent'],
      ['--on-tally-program', '--tally-program'],
      ['--on-tally-preview', '--tally-preview'],
    ];
    for (const [fg, bg] of pairs) expect(contrast(t[fg]!, t[bg]!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps a badge or hint inside a card head readable: an opaque panel chip, and the head text color', () => {
    const app = read('../apps/ui/src/styles/app.css');
    expect(rulesFor(app, '.card-head .badge')).toMatch(/background:\s*var\(--panel\)/);
    expect(rulesFor(app, '.card-head .hint')).toMatch(/color:\s*var\(--card-head-text\)/);
    for (const fg of ['--go', '--stop', '--accent', '--muted', '--text-2']) expect(contrast(t[fg]!, t['--panel']!), fg).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the title bar readable', () => {
    for (const fg of ['--titlebar-text', '--titlebar-muted', '--titlebar-text-dim']) expect(contrast(t[fg]!, t['--titlebar-bg']!), fg).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t['--titlebar-mark']!, t['--titlebar-bg']!)).toBeGreaterThanOrEqual(3);
  });

  it('gives Iris Deep fills an edge that shows on every surface', () => {
    for (const fg of ['--btn-primary-border', '--btn-primary-border-hover']) expect(lowest(t, fg), fg).toBeGreaterThanOrEqual(3);
    // Iris Deep alone is under 3:1 on the dark surfaces, so the edge is Iris Light there, not the fill.
    if (theme === 'dark' && colors === 'graphite') expect(Math.max(...SURFACES.map((s) => contrast(t['--btn-primary-bg']!, t[s]!)))).toBeLessThan(3);
    // Kinetic's Iris dark fill is under 3:1 on the panels, so its edge is Iris Light too.
    if (theme === 'dark' && colors === 'iris') expect(Math.min(...SURFACES.map((s) => contrast(t['--btn-primary-bg']!, t[s]!)))).toBeLessThan(3);
  });

  // C5: Iris carries Kinetic 1.9.11's resting and raised shadows; Graphite stays flat, with a transparent zero shadow
  // (not none) so the token stays valid inside a comma box-shadow list.
  it(colors === 'graphite' ? 'keeps Graphite flat with shadows valid inside a comma list' : "carries Kinetic's Iris shadows", () => {
    const kinetic: Record<string, Record<string, string>> = {
      dark: { '--shadow-1': '0 1px 2px rgba(6, 3, 12, 0.36), 0 2px 6px rgba(6, 3, 12, 0.22)', '--shadow-2': '0 2px 4px rgba(6, 3, 12, 0.36), 0 8px 20px rgba(6, 3, 12, 0.34)' },
      light: { '--shadow-1': '0 1px 2px rgba(46, 27, 77, 0.08), 0 2px 6px rgba(46, 27, 77, 0.06)', '--shadow-2': '0 2px 4px rgba(46, 27, 77, 0.09), 0 8px 20px rgba(46, 27, 77, 0.12)' },
    };
    for (const name of ['--shadow-1', '--shadow-2']) expect(t[name], name).toBe(colors === 'graphite' ? '0 0 0 0 transparent' : kinetic[theme]![name]);
  });
});

describe('selected Iris Deep fills', () => {
  const kit = read('../apps/ui/src/styles/kit.css');

  it('draw the primary button edge inside, so the selection shows on the dark surfaces', () => {
    for (const selector of ['.seg button.active', '.tab.active']) expect(rulesFor(kit, selector), selector).toMatch(/inset 0 0 0 1px var\(--btn-primary-border\)/);
    expect(rulesFor(kit, '.btn.primary')).toMatch(/border-color:\s*var\(--btn-primary-border\)/);
    expect(rulesFor(kit, '.btn.primary:where(:hover:not(:disabled))')).toMatch(/border-color:\s*var\(--btn-primary-border-hover\)/);
  });
});

describe('Iris, the default', () => {
  it("copies Kinetic's resolved Iris Ink values, and Graphite keeps its own", () => {
    const iris = themeTokens(TOKENS, 'dark');
    const irisLight = themeTokens(TOKENS, 'light');
    const graphite = themeTokens(TOKENS, 'dark', 'graphite');
    const paper = themeTokens(TOKENS, 'light', 'graphite');
    expect([iris['--bg'], iris['--panel'], iris['--titlebar-bg'], iris['--btn-primary-bg'], iris['--card-head-bg']]).toEqual(['#15101f', '#1f1832', '#0d0914', '#7551a1', '#6b4a94']);
    expect([irisLight['--bg'], irisLight['--panel'], irisLight['--titlebar-bg'], irisLight['--btn-primary-bg'], irisLight['--text']]).toEqual(['#f6f2fb', '#fdfbff', '#e7def3', '#6b4a94', '#1e1530']);
    expect([graphite['--bg'], graphite['--titlebar-bg'], paper['--bg'], paper['--titlebar-bg']]).toEqual(['#1c2126', '#111418', '#f7f4ef', '#eae5dc']);
  });

  it('draws the ambient glow in Iris only, fixed to the window', () => {
    expect(themeTokens(TOKENS, 'dark')['--bg-glow']).toBe('rgba(107, 74, 148, 0.2)');
    expect(themeTokens(TOKENS, 'light')['--bg-glow']).toBe('rgba(107, 74, 148, 0.08)');
    expect(themeTokens(TOKENS, 'dark')['--paper-grain']).toContain('radial-gradient(1100px 520px at 10% -10%, rgba(107, 74, 148, 0.2), transparent 62%)');
    for (const theme of ['dark', 'light'] as const) expect(themeTokens(TOKENS, theme, 'graphite')['--paper-grain']).toBe('none');
    expect(rulesFor(TOKENS, 'body')).toMatch(/background-image:\s*var\(--paper-grain\);\s*background-attachment:\s*fixed;/);
  });

  it('defines every Iris token in Graphite too, so no Iris color leaks into Graphite', () => {
    for (const theme of ['dark', 'light'] as const) {
      const iris = themeTokens(TOKENS, theme);
      const graphite = themeTokens(TOKENS, theme, 'graphite');
      for (const name of Object.keys(iris)) expect(graphite[name], `${theme} ${name}`).toBeDefined();
    }
  });
});

describe('measured contrast pairs, Iris, pinned', () => {
  const dark = themeTokens(TOKENS, 'dark');
  const light = themeTokens(TOKENS, 'light');
  const cases: Array<[string, number, number]> = [
    ['dark text, lowest', lowest(dark, '--text'), 12.28],
    ['dark text-2, lowest', lowest(dark, '--text-2'), 8.54],
    ['dark muted, lowest', lowest(dark, '--muted'), 5.5],
    ['dark accent on the accent tint over a raised panel', contrast(dark['--accent']!, over(dark['--accent-soft']!, dark['--panel-2']!)), 4.83],
    ['dark control edge, lowest', lowest(dark, '--border-input'), 3.61],
    ['dark focus ring, lowest', lowest(dark, '--focus'), 5.76],
    ['dark primary button edge, lowest', lowest(dark, '--btn-primary-border'), 4.79],
    ['dark primary button', contrast(dark['--btn-primary-text']!, dark['--btn-primary-bg']!), 5.79],
    ['dark primary button hover', contrast(dark['--btn-primary-text']!, dark['--btn-primary-hover']!), 4.71],
    ['dark card head', contrast(dark['--card-head-text']!, dark['--card-head-bg']!), 6.59],
    ['dark title bar text', contrast(dark['--titlebar-text']!, dark['--titlebar-bg']!), 17.69],
    ['dark title bar dim', contrast(dark['--titlebar-text-dim']!, dark['--titlebar-bg']!), 7.92],
    ['dark title bar mark', contrast(dark['--titlebar-mark']!, dark['--titlebar-bg']!), 4.41],
    ['light text, lowest', lowest(light, '--text'), 13.89],
    ['light muted, lowest', lowest(light, '--muted'), 5.59],
    ['light control edge, lowest', lowest(light, '--border-input'), 3.31],
    ['light control edge on the accent tint over the well (the one pair under 3:1, unused)', contrast(light['--border-input']!, over(light['--accent-soft']!, light['--bg-2']!)), 2.96],
    ['light control edge on the field tile', contrast(light['--border-input']!, light['--field-tile']!), 3.08],
    ['light focus ring, lowest', lowest(light, '--focus'), 5.52],
    ['light primary button', contrast(light['--btn-primary-text']!, light['--btn-primary-bg']!), 6.59],
    ['light title bar text', contrast(light['--titlebar-text']!, light['--titlebar-bg']!), 13.39],
    ['light title bar dim', contrast(light['--titlebar-text-dim']!, light['--titlebar-bg']!), 5.39],
    ['light title bar mark', contrast(light['--titlebar-mark']!, light['--titlebar-bg']!), 5.32],
  ];
  it.each(cases)('%s', (_name, ratio, expected) => {
    expect(ratio).toBeCloseTo(expected, 2);
  });
});

describe('measured contrast pairs, Graphite, pinned', () => {
  const dark = themeTokens(TOKENS, 'dark', 'graphite');
  const light = themeTokens(TOKENS, 'light', 'graphite');
  const cases: Array<[string, number, number]> = [
    ['dark text, lowest', lowest(dark, '--text'), 10.68],
    ['dark text-2, lowest', lowest(dark, '--text-2'), 7.71],
    ['dark muted, lowest', lowest(dark, '--muted'), 5.26],
    ['dark accent on the accent tint over a raised panel', contrast(dark['--accent']!, over(dark['--accent-soft']!, dark['--panel-2']!)), 4.61],
    ['dark stop on its tint over a raised panel', contrast(dark['--stop']!, over(dark['--stop-soft']!, dark['--panel-2']!)), 4.59],
    ['dark control edge on the accent tint over a raised panel', contrast(dark['--border-input']!, over(dark['--accent-soft']!, dark['--panel-2']!)), 3.63],
    ['dark control edge, lowest', lowest(dark, '--border-input'), 3.88],
    ['dark focus ring, lowest', lowest(dark, '--focus'), 4.11],
    ['dark primary button edge, lowest', lowest(dark, '--btn-primary-border'), 4.11],
    ['dark go, lowest', lowest(dark, '--go'), 5.8],
    ['dark stop, lowest', lowest(dark, '--stop'), 4.93],
    ['dark red ink, lowest', lowest(dark, '--red-ink'), 4.65],
    ['dark blue ink, lowest', lowest(dark, '--blue-ink'), 5.31],
    ['dark primary button', contrast(dark['--btn-primary-text']!, dark['--btn-primary-bg']!), 9.3],
    ['dark primary button hover', contrast(dark['--btn-primary-text']!, dark['--btn-primary-hover']!), 6.31],
    ['dark go button', contrast(dark['--on-go']!, dark['--go-btn']!), 8.03],
    ['dark stop button', contrast(dark['--on-stop']!, dark['--stop-btn']!), 4.88],
    ['dark warn button', contrast(dark['--on-warn']!, dark['--warn-btn']!), 9.36],
    ['dark tab text on the strip', contrast(dark['--tab-text']!, dark['--tabstrip-bg']!), 8.0],
    ['dark title bar text', contrast(dark['--titlebar-text']!, dark['--titlebar-bg']!), 16.83],
    ['dark title bar dim', contrast(dark['--titlebar-text-dim']!, dark['--titlebar-bg']!), 8.29],
    ['dark title bar mark', contrast(dark['--titlebar-mark']!, dark['--titlebar-bg']!), 6.47],
    ['light text, lowest', lowest(light, '--text'), 12.68],
    ['light text-2, lowest', lowest(light, '--text-2'), 8.19],
    ['light muted, lowest', lowest(light, '--muted'), 5.21],
    ['light accent on the accent tint over the well', contrast(light['--accent']!, over(light['--accent-soft']!, light['--bg-2']!)), 4.99],
    ['light control edge, lowest', lowest(light, '--border-input'), 3.58],
    ['light control edge on the field tile', contrast(light['--border-input']!, light['--field-tile']!), 3.44],
    ['light focus ring, lowest', lowest(light, '--focus'), 5.42],
    ['light primary button edge, lowest', lowest(light, '--btn-primary-border'), 7.98],
    ['light go, lowest', lowest(light, '--go'), 5.16],
    ['light stop, lowest', lowest(light, '--stop'), 5.84],
    ['light warn, lowest', lowest(light, '--warn'), 5.41],
    ['light go button', contrast(light['--on-go']!, light['--go-btn']!), 6.01],
    ['light title bar text', contrast(light['--titlebar-text']!, light['--titlebar-bg']!), 12.93],
    ['light title bar dim', contrast(light['--titlebar-text-dim']!, light['--titlebar-bg']!), 5.31],
    ['light title bar mark', contrast(light['--titlebar-mark']!, light['--titlebar-bg']!), 5.52],
  ];
  it.each(cases)('%s', (_name, ratio, expected) => {
    expect(ratio).toBeCloseTo(expected, 2);
  });
});

describe.each(['iris', 'graphite'] as const)('display theme and fixed plate colors, %s', (name) => {
  const t = eventTheme(read('shared/brand/theme.css'), name);

  it('matches the measured display pairs', () => {
    const iris: Array<[string, string, number]> = [
      ['--theme-ink', '--theme-surface', 16.75],
      ['--theme-ink', '--theme-surface-alt', 15.27],
      ['--theme-ink-muted', '--theme-surface', 7.5],
      ['--theme-ink-muted', '--theme-surface-alt', 6.84],
      ['--theme-accent', '--theme-surface', 7.86],
      ['--theme-accent', '--theme-surface-alt', 7.16],
      ['--theme-accent-ink', '--theme-accent-fill', 6.59],
      ['--theme-ink', '--theme-accent-fill', 6.22],
      ['--theme-ink', '--plate-ready', 4.97],
      ['--theme-ink', '--alliance-blue', 5.31],
      ['--theme-ink', '--alliance-red', 3.93],
      ['--plate-ink', '--theme-surface-alt', 15.5],
      ['--plate-ink', '--plate-ready', 5.04],
      ['--plate-ink', '--plate-stop', 4.88],
      ['--emergency-ink', '--emergency-fill', 9.36],
      ['--alliance-red', '--theme-surface', 4.26],
      ['--alliance-red', '--theme-surface-alt', 3.88],
      ['--alliance-blue', '--theme-surface', 3.15],
      ['--alliance-blue', '--theme-surface-alt', 2.88],
      ['--theme-rule', '--theme-surface', 1.54],
      ['--theme-rule', '--theme-surface-alt', 1.4],
      ['--theme-accent-fill', '--theme-surface', 2.69],
      // The alliance wash: the plate of a loaded, live, or final match.
      ['--theme-ink', '--red-wash', 12.4],
      ['--theme-ink', '--blue-wash', 12.54],
      ['--theme-ink-muted', '--red-wash', 5.55],
      ['--theme-ink-muted', '--blue-wash', 5.62],
    ];
    const graphite: Array<[string, string, number]> = [
      ['--theme-ink', '--theme-surface', 14.78],
      ['--theme-ink-muted', '--theme-surface', 7.28],
      ['--theme-accent', '--theme-surface', 5.68],
      ['--theme-ink', '--alliance-blue', 5.39],
      ['--theme-ink', '--alliance-red', 3.99],
      ['--theme-ink', '--plate-ready', 5.04],
      ['--theme-ink', '--plate-stop', 4.88],
      ['--emergency-ink', '--emergency-fill', 9.36],
      ['--alliance-red', '--theme-surface', 3.7],
      ['--alliance-blue', '--theme-surface', 2.74],
      ['--plate-ink', '--theme-surface-alt', 13.54],
      // The Graphite wash, measured in this build.
      ['--theme-ink', '--red-wash', 11.46],
      ['--theme-ink', '--blue-wash', 11.24],
      ['--theme-ink-muted', '--red-wash', 5.65],
      ['--theme-ink-muted', '--blue-wash', 5.54],
    ];
    for (const [fg, bg, expected] of name === 'iris' ? iris : graphite) expect(contrast(t[fg]!, t[bg]!), `${fg} on ${bg}`).toBeCloseTo(expected, 2);
  });

  it('lays the alliance wash as 24% of the alliance color over the plate color', () => {
    for (const side of ['red', 'blue']) {
      const [r, g, b] = parseColor(t[`--alliance-${side}`]!);
      expect(parseColor(t[`--${side}-wash`]!), side).toEqual(parseColor(over(`rgba(${r}, ${g}, ${b}, 0.24)`, t['--theme-surface-alt']!)));
    }
  });

  if (name === 'iris') {
    it('keeps text readable over the full Iris glow, the worst case', () => {
      const glow = over(t['--bg-glow']!, t['--theme-surface']!);
      expect(glow).toBe('rgb(38, 28, 54)');
      const cases: Array<[string, number]> = [
        ['--theme-ink', 14.49],
        ['--theme-ink-muted', 6.49],
        ['--theme-accent', 6.79],
        ['--alliance-red', 3.68],
        ['--alliance-blue', 2.73],
      ];
      for (const [fg, expected] of cases) expect(contrast(t[fg]!, glow), fg).toBeCloseTo(expected, 2);
    });
  }

  it('keeps every plate state at 4.5:1 for all text, as venue surfaces need', () => {
    const pairs: Array<[string, string]> = [
      ['--plate-ink', '--theme-surface-alt'],
      ['--plate-ink', '--plate-ready'],
      ['--plate-ink', '--plate-stop'],
      ['--theme-ink', '--theme-surface'],
      ['--theme-ink', '--plate-stop'],
      ['--theme-ink', '--red-wash'],
      ['--theme-ink', '--blue-wash'],
      ['--theme-ink-muted', '--red-wash'],
      ['--theme-ink-muted', '--blue-wash'],
      ['--plate-warn-ink', '--plate-warn'],
      ['--emergency-ink', '--emergency-fill'],
    ];
    for (const [fg, bg] of pairs) expect(contrast(t[fg]!, t[bg]!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    if (name === 'iris') {
      const glow = over(t['--bg-glow']!, t['--theme-surface']!);
      for (const fg of ['--theme-ink', '--theme-ink-muted', '--theme-accent']) expect(contrast(t[fg]!, glow), fg).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps Paper off the alliance red fill on venue surfaces, where it falls under 4.5:1', () => {
    expect(contrast(t['--theme-ink']!, t['--alliance-red']!)).toBeLessThan(4.5);
    // So an alliance color only ever paints an empty bar: a pseudo-element with no text.
    const files = ['shared/surface.css', 'display/display.css', 'timer/timer.css', 'pit/pit.css', 'shared/tablet.css', 'shared/work.css', 'ref/ref.css'];
    for (const file of files) {
      const css = read(file);
      for (const [list, body] of rules(css)) {
        if (!/background(-color)?\s*:\s*var\(--(side-color|alliance-red|alliance-blue)/.test(body)) continue;
        for (const selector of list.split(',').map((x) => x.trim())) {
          expect(selector, `${file}: ${selector}`).toMatch(/::?(before|after)$/);
          expect(rulesFor(css, selector), `${file}: ${selector}`).toMatch(/content:\s*''/);
        }
      }
    }
  });

  it('marks a winner with the word and an outline, never color alone', () => {
    const css = read('shared/surface.css');
    expect(css).toMatch(/\.side-plate\[data-word='Winner'\][^{]*\{[^}]*outline:/);
    expect(rulesFor(css, ".arena .half[data-word='winner']")).toMatch(/outline:\s*calc\(6 \* var\(--px\)\) solid var\(--theme-ink\)/);
    expect(rulesFor(css, ".arena .half[data-word='tie']")).toMatch(/outline:/);
  });
});

describe('the arena frame', () => {
  const css = read('shared/surface.css');

  it('washes a half in its alliance only through the side marker, and keeps a plain half on the plate color', () => {
    expect(rulesFor(css, ".arena .half[data-side='red']")).toMatch(/background:\s*var\(--red-wash\)/);
    expect(rulesFor(css, ".arena .half[data-side='blue']")).toMatch(/background:\s*var\(--blue-wash\)/);
    expect(rulesFor(css, '.arena .half[data-plain]')).toMatch(/background:\s*var\(--theme-surface-alt\)/);
    for (const [, body] of rules(css)) if (/--(red|blue)-wash/.test(body)) expect(body).toMatch(/background:\s*var\(--(red|blue)-wash\)/);
  });

  it('draws the 24 px outer bar on every half and queue row, and sets STOP on the Ember plate in Paper', () => {
    expect(vars(css)['--a-bar']).toBe('calc(24 * var(--px))');
    expect(rulesFor(css, ".arena .half[data-side='red']::before")).toMatch(/width:\s*var\(--a-bar\)/);
    expect(rulesFor(css, ".arena .qrow > [data-side='blue']::before")).toMatch(/width:\s*var\(--a-bar\)/);
    expect(rulesFor(css, '.arena .center.stop')).toMatch(/background:\s*var\(--plate-stop\);\s*color:\s*var\(--plate-ink\)/);
  });

  it('scopes every new rule to the arena, so pages that have not moved keep their look', () => {
    const start = css.indexOf('\n.arena {');
    for (const [selector] of rules(css.slice(start))) {
      for (const one of selector.split(',').map((x) => x.trim())) expect(one, one).toMatch(/^(\.arena|:root\[data-reversed\] \.arena|\.lostband)/);
    }
  });
});

describe.each([
  ['groundwork.theme.json', 'iris'],
  ['groundwork-graphite.theme.json', 'graphite'],
] as const)('the event theme token file %s', (file, name) => {
  const json = JSON.parse(read(`shared/brand/${file}`)) as {
    color: Record<string, { $value: string } | string>;
    font: Record<string, { $value: string[] } | string>;
    shape: { corner: { $value: string } };
    motion: { level: { $value: string } };
  };
  const css = eventTheme(read('shared/brand/theme.css'), name);
  const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  /** The tokens of a group, without its `$type`. */
  const tokensOf = <T>(group: Record<string, { $value: T } | string>) => Object.entries(group).flatMap(([k, v]) => (typeof v === 'string' ? [] : [[k, v.$value] as const]));

  it('carries the same colors as its theme.css block', () => {
    expect(tokensOf(json.color)).toHaveLength(9);
    for (const [key, $value] of tokensOf(json.color)) {
      const fromCss = parseColor(css[`--theme-${kebab(key)}`]!);
      const fromJson = parseColor($value);
      expect(fromCss.slice(0, 3), key).toEqual(fromJson.slice(0, 3));
      expect(fromCss[3], key).toBeCloseTo(fromJson[3], 2);
    }
  });

  it('carries the same fonts, corner, and motion', () => {
    for (const [key, $value] of tokensOf(json.font)) expect(css[`--theme-font-${key}`], key).toContain(`'${$value[0]}'`);
    expect(css['--theme-corner']).toBe(json.shape.corner.$value);
    expect(css['--theme-motion']).toBe(json.motion.level.$value);
  });

  it('pins its colors', () => {
    const colors = tokensOf(json.color).map(([, v]) => v);
    expect(colors).toEqual(
      name === 'iris'
        ? ['#15101F', '#1F1832', '#F5F1FB', '#AA9FC2', '#B79CE0', '#FBF8FF', '#6B4A94', '#3B2F58', '#3F7355']
        : ['#1C2126', '#222830', '#F7F4EF', '#B3ADA4', '#A98CD1', '#F7F4EF', '#4E356E', '#7A756C59', '#3F7355'],
    );
  });
});

describe('the Iris event theme', () => {
  it("copies Kinetic's Iris Ink dark operator tokens", () => {
    const json = JSON.parse(read('shared/brand/groundwork.theme.json')) as { color: Record<string, { $value: string }> };
    const ops = themeTokens(TOKENS, 'dark');
    const map: Array<[string, string]> = [
      ['surface', '--bg'],
      ['surfaceAlt', '--panel'],
      ['ink', '--text'],
      ['inkMuted', '--muted'],
      ['accent', '--accent'],
      ['accentInk', '--card-head-text'],
      ['accentFill', '--card-head-bg'],
      ['rule', '--border'],
    ];
    for (const [key, token] of map) expect(json.color[key]!.$value.toLowerCase(), key).toBe(ops[token]!.toLowerCase());
  });

  it('carries the operator glow on Iris and none on Graphite', () => {
    const css = read('shared/brand/theme.css');
    expect(eventTheme(css, 'iris')['--paper-grain']).toBe(themeTokens(TOKENS, 'dark')['--paper-grain']);
    expect(eventTheme(css, 'iris')['--bg-glow']).toBe('rgba(107, 74, 148, 0.2)');
    expect(eventTheme(css, 'graphite')['--paper-grain']).toBe('none');
  });

  it('defines every themed token in Graphite too, so no Iris value leaks into Graphite', () => {
    const graphite = vars(`x{${blockOf(stripComments(read('shared/brand/theme.css')), /^:root\[data-event-theme='graphite'\]\s*\{/m)}}`);
    for (const k of Object.keys(eventTheme(read('shared/brand/theme.css'), 'iris'))) {
      if (k.startsWith('--theme-') || k.endsWith('-wash') || k === '--bg-glow' || k === '--paper-grain') {
        if (k.startsWith('--theme-font') || k === '--theme-corner' || k === '--theme-motion') continue;
        expect(graphite[k], k).toBeDefined();
      }
    }
  });
});

describe('shape', () => {
  it("uses Kinetic's radii in the operator tokens", () => {
    const t = themeTokens(TOKENS, 'dark');
    expect([t['--radius-xs'], t['--radius-sm'], t['--radius-md'], t['--radius'], t['--radius-lg'], t['--radius-pill']]).toEqual(['6px', '8px', '10px', '12px', '16px', '999px']);
    expect(eventTheme(read('shared/brand/theme.css'))['--theme-corner']).toBe(t['--radius']);
  });

  it('sets corners only through the radius tokens', () => {
    const files = ['shared/surface.css', 'display/display.css', 'timer/timer.css', 'pit/pit.css', 'shared/tablet.css', 'shared/work.css', 'ref/ref.css', 'front/front.css'];
    for (const file of files) {
      for (const m of stripComments(read(file)).matchAll(/border(?:-[a-z]+)?-radius\s*:\s*([^;]+);/g)) {
        const value = m[1]!.replace(/var\(--(radius[a-z-]*|d-corner[a-z-]*|theme-corner)\)/g, 'T').replace(/calc\(|max\(0px,|\)|-|\s|var\(--d-rule|T|0|,|50%/g, '');
        expect(value, `${file}: ${m[1]}`).toBe('');
      }
    }
  });

  it('keeps pages flat: no gradients, and no shadow but the focus ring', () => {
    const files = ['shared/surface.css', 'display/display.css', 'timer/timer.css', 'pit/pit.css', 'shared/tablet.css', 'shared/work.css', 'ref/ref.css', 'front/front.css'];
    for (const file of files) {
      const css = stripComments(read(file));
      expect(css, file).not.toMatch(/gradient\(/);
      for (const m of css.matchAll(/box-shadow\s*:\s*([^;]+);/g)) expect(m[1]!.trim(), file).toMatch(/^(var\(--focus-ring(-head)?\)|none)$/);
    }
  });
});

describe('touch targets on the tablets', () => {
  const tablet = read('shared/tablet.css');
  const work = read('shared/work.css');
  const ref = read('ref/ref.css');
  const t = themeTokens(TOKENS, 'dark');

  it('sizes the touch tokens at 44 px, and Stop All at 88 px', () => {
    expect(Number.parseFloat(t['--target-touch']!)).toBeGreaterThanOrEqual(44);
    expect(Number.parseFloat(t['--target-stop-all']!)).toBeGreaterThanOrEqual(88);
  });

  it('gives every control the touch height', () => {
    for (const selector of ['.btn', '.seg button', '.field-row']) expect(rulesFor(tablet, selector), selector).toMatch(/min-height:\s*var\(--target-touch\)/);
    expect(rulesFor(tablet, '.btn.stop-all')).toMatch(/min-height:\s*var\(--target-stop-all\)/);
    for (const selector of ['.fs-work button', '.fs-work select', '.fs-work input', '.fs-row']) expect(rulesFor(work, selector), selector).toMatch(/min-height:\s*var\(--target-touch\)/);
  });

  it('sets touch text at 15 px or larger, and mono labels at 12 px or larger', () => {
    for (const css of [tablet, work, ref]) {
      for (const m of stripComments(css).matchAll(/font(?:-size)?\s*:\s*(?:\d+\s+)?(\d+(?:\.\d+)?)px/g)) expect(Number(m[1]), m[0]).toBeGreaterThanOrEqual(12);
    }
  });
});
