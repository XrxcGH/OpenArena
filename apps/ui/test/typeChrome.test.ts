// The operator chrome reads at a desk: a real type scale with a 12 px floor, a page entrance short enough that a
// page is never read washed out, no stray nav marker, and red fill kept for the robot stop alone.
// Vitest has no layout engine, so these read the CSS that sets it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = join(__dirname, '..', 'src');
const read = (...p: string[]) => readFileSync(join(...p), 'utf8');
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const STYLES = ['kit.css', 'pageKit.css', 'titlebar.css', 'app.css'] as const;
const css = Object.fromEntries(STYLES.map((f) => [f, strip(read(src, 'styles', f))])) as Record<(typeof STYLES)[number], string>;
const tokens = strip(read(__dirname, '..', '..', '..', 'surfaces', 'shared', 'brand', 'tokens.css'));

interface Rule {
  selectors: string[];
  body: string;
}

/** Every innermost rule (rules inside @media come out on their own), with its selector list split. */
function rules(text: string): Rule[] {
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1]!.split(',').map((s) => s.trim()), body: m[2]! }));
}

/** The first rule whose selector list holds `selector` as one of its items. */
function rule(text: string, selector: string): string {
  const found = rules(text).find((r) => r.selectors.includes(selector));
  expect(found, selector).toBeDefined();
  return found!.body;
}

describe('type scale', () => {
  it("keeps Kinetic's 14 px body and sets the desk steps in one place", () => {
    expect(tokens).toMatch(/--t-base:\s*14px;/);
    const scale = rules(css['app.css']).filter((r) => r.selectors.length === 1 && r.selectors[0] === ':root' && r.body.includes('--t-body'));
    expect(scale.length, 'one :root block sets the scale').toBe(1);
    const body = scale[0]!.body;
    for (const [name, px] of [['--t-body', 14], ['--t-dense', 13], ['--t-hint', 13], ['--t-small', 12], ['--t-label', 12]] as const) {
      expect(body, name).toMatch(new RegExp(`${name}:\\s*${px}px;`));
    }
  });

  it('sizes the shared parts from the scale, not a px literal', () => {
    const uses: Array<[keyof typeof css, string, string]> = [
      ['kit.css', '.label', '--t-label'],
      ['kit.css', '.table th', '--t-label'],
      ['kit.css', '.nav-section-title', '--t-label'],
      ['kit.css', '.menu-title', '--t-label'],
      ['kit.css', '.kbd', '--t-label'],
      ['app.css', '.tb-beta', '--t-label'],
      ['kit.css', '.hint', '--t-hint'],
      ['kit.css', '.btn', '--t-dense'],
      ['kit.css', '.table', '--t-dense'],
      ['kit.css', '.statusbar', '--t-dense'],
      ['kit.css', '.badge', '--t-small'],
      ['kit.css', '.chip', '--t-small'],
      ['kit.css', '.panel-head', '--t-title'],
    ];
    for (const [file, selector, token] of uses) expect(rule(css[file], selector), selector).toMatch(new RegExp(`font-size:\\s*var\\(${token}\\)`));
  });

  it('keeps a 12 px floor, and px literals only on glyphs and display sizes', () => {
    const allowed = new Set([
      '.nav-icon',
      '.nav-collapse-icon',
      '.btn.icon',
      '.btn.icon.small',
      '.modal .modal-head .modal-x',
      '.toast .toast-icon',
      '.toast .toast-close',
      '.empty-icon',
      '.empty-title',
      '.empty.pg-compact .empty-title',
      '.big-url',
      '.big-url.sm',
      '.about-name',
      '.page-header h1',
    ]);
    for (const file of STYLES) {
      for (const r of rules(css[file])) {
        for (const m of r.body.matchAll(/font-size:\s*([\d.]+)px/g)) {
          const where = `${file} ${r.selectors.join(', ')}`;
          expect(Number(m[1]), where).toBeGreaterThanOrEqual(12);
          for (const s of r.selectors) expect(allowed.has(s), where).toBe(true);
        }
      }
    }
  });
});

describe('motion', () => {
  it('fades a page in, opacity only, in 120 ms', () => {
    const page = rule(css['kit.css'], '.page-anim');
    expect(page).toMatch(/animation:\s*kf-fade-in var\(--dur-fast\)/);
    expect(page).not.toMatch(/kf-slide-up|--dur-slow/);
    expect(tokens).toMatch(/--dur-fast:\s*120ms;/);
  });

  it('never stacks a second fade inside a page', () => {
    for (const nested of ['.page-anim .fade-in', '.page-anim .stagger > *', '.page-anim .page-anim']) expect(rule(css['kit.css'], nested), nested).toMatch(/animation:\s*none/);
  });

  it('drops the old nav marker at once and grows the new one with no overshoot', () => {
    const leaving = rule(css['kit.css'], '.nav-item::before');
    expect(leaving).toMatch(/transition:\s*none/);
    expect(leaving).not.toContain('--ease-spring');
    const arriving = rule(css['kit.css'], '.nav-item.active::before');
    expect(arriving).toMatch(/transform:\s*scaleY\(1\)/);
    expect(arriving).toMatch(/transition:\s*transform var\(--dur-fast\) var\(--ease\)/);
    expect(arriving).not.toContain('--ease-spring');
  });
});

describe('stop, abort, and danger buttons', () => {
  it('keeps the red fill for the robot stop alone', () => {
    const stop = rule(css['kit.css'], '.btn.stop');
    expect(stop).toMatch(/background:\s*var\(--stop-btn\)/);
    expect(stop).toMatch(/color:\s*var\(--on-stop\)/);
    const abort = rule(css['kit.css'], '.btn.abort');
    expect(abort).toMatch(/background:\s*var\(--stop-soft\)/);
    expect(abort).toMatch(/color:\s*var\(--stop\)/);
    expect(abort).not.toContain('--stop-btn');
    const danger = rule(css['kit.css'], '.btn.danger');
    expect(danger).toMatch(/color:\s*var\(--stop\)/);
    expect(danger).not.toMatch(/background|--stop-btn/);
  });

  it('gives the desk abort the abort look and leaves every Stop All a stop', () => {
    const keys = read(src, 'shell', 'FieldKeys.tsx');
    expect(keys).toMatch(/className="btn abort"[^\n]*\n\s*Abort match/);
    expect(keys).not.toMatch(/className="btn stop"[^\n]*\n\s*Abort match/);
    for (const file of [join(src, 'shell', 'FieldKeys.tsx'), join(src, 'shell', 'EventBar.tsx')]) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(/className="btn stop[^"]*"[\s\S]{0,400}?<\/button>/g)) expect(m[0], file).toMatch(/Stop All|STOP_MATCH_LABEL/);
    }
  });
});

describe('elevation (product-ui C5)', () => {
  it('rests panels, cards, and toasts on --shadow-1 and lifts a hovered button with it', () => {
    for (const selector of ['.panel', '.card']) expect(rule(css['kit.css'], selector), selector).toMatch(/box-shadow:\s*var\(--shadow-1\)/);
    expect(css['kit.css']).toMatch(/\.toast \{[^}]*box-shadow:\s*var\(--shadow-1\)/);
    expect(rule(css['kit.css'], '.btn:where(:hover:not(:disabled):not(.ghost))')).toMatch(/box-shadow:\s*var\(--shadow-1\)/);
  });
});
