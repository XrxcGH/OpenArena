/**
 * Small readers for the brand CSS files, shared by the legibility tests:
 * custom properties by theme block, colors with alpha laid over a solid, and
 * WCAG 2.1 contrast ratios.
 */
import { readFileSync } from 'node:fs';

const root = new URL('..', import.meta.url);

/** A surfaces file as text. */
export const read = (rel: string): string => readFileSync(new URL(rel, root), 'utf8');

/** CSS without comments. */
export const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Custom properties declared in a CSS text, last one wins. */
export function vars(css: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of stripComments(css).matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}

/** The declarations of every rule whose selector list contains `selector` exactly, joined. */
export function rulesFor(css: string, selector: string): string {
  const out: string[] = [];
  for (const m of stripComments(css).matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const selectors = m[1]!.split(',').map((s) => s.trim());
    if (selectors.includes(selector)) out.push(m[2]!);
  }
  return out.join(';');
}

/** Every rule as [selector text, declarations]. */
export function rules(css: string): Array<[string, string]> {
  return [...stripComments(css).matchAll(/([^{}@]+)\{([^{}]*)\}/g)].map((m) => [m[1]!.trim(), m[2]!]);
}

/** The declarations of the first block whose head matches `head`, in CSS without comments. */
export function blockOf(text: string, head: RegExp): string {
  const m = head.exec(text);
  if (!m) throw new Error(`no block for ${head}`);
  const start = text.indexOf('{', m.index) + 1;
  return text.slice(start, text.indexOf('}', start));
}

/** The two built-in event themes for display surfaces: Iris (the default) and Graphite (`<html data-event-theme='graphite'>`). */
export type EventTheme = 'iris' | 'graphite';

/** The display theme tokens (theme.css) for one event theme: the `:root` block, with the Graphite block laid over it for Graphite. */
export function eventTheme(css: string, theme: EventTheme = 'iris'): Record<string, string> {
  const text = stripComments(css);
  const out = vars(`x{${blockOf(text, /^:root\s*\{/m)}}`);
  if (theme === 'graphite') Object.assign(out, vars(`x{${blockOf(text, /^:root\[data-event-theme='graphite'\]\s*\{/m)}}`));
  return out;
}

/** The two operator color themes: Iris (the default) and Graphite (`<html data-colors='graphite'>`). */
export type Colors = 'iris' | 'graphite';

/**
 * The operator tokens for one mode and color theme, in cascade order: the
 * shared `:root` block, the Iris dark block (`:root, :root[data-theme='dark']`),
 * then the Iris light block, the Graphite block, and the Graphite light block
 * as the mode and the theme call for them.
 */
export function themeTokens(css: string, theme: 'dark' | 'light', colors: Colors = 'iris'): Record<string, string> {
  const text = stripComments(css);
  const block = (head: RegExp) => blockOf(text, head);
  const heads = [/^:root\s*\{/m, /^:root,\s*:root\[data-theme='dark'\]\s*\{/m];
  if (theme === 'light') heads.push(/^:root\[data-theme='light'\]\s*\{/m);
  if (colors === 'graphite') heads.push(/^:root\[data-colors='graphite'\]\s*\{/m);
  if (colors === 'graphite' && theme === 'light') heads.push(/^:root\[data-colors='graphite'\]\[data-theme='light'\]\s*\{/m);
  const all: Record<string, string> = {};
  for (const head of heads) Object.assign(all, vars(`x{${block(head)}}`));
  // Resolve var(--x) references one level deep, as the tokens use them.
  for (const [k, v] of Object.entries(all)) {
    const ref = /^var\((--[a-z0-9-]+)\)$/.exec(v);
    if (ref && all[ref[1]!]) all[k] = all[ref[1]!]!;
  }
  return all;
}

export type Rgba = [number, number, number, number];

/** Parses #rgb, #rrggbb, #rrggbbaa, rgb(), and rgba(). */
export function parseColor(value: string): Rgba {
  const v = value.trim().toLowerCase();
  let m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(v);
  if (m) {
    const n = Number.parseInt(m[1]!, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, m[2] ? Number.parseInt(m[2], 16) / 255 : 1];
  }
  m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v);
  if (m) return [Number.parseInt(m[1]! + m[1]!, 16), Number.parseInt(m[2]! + m[2]!, 16), Number.parseInt(m[3]! + m[3]!, 16), 1];
  m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(v);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
  throw new Error(`not a color: ${value}`);
}

/** Lays `top` over `base` (base must be solid), as a browser paints it. */
export function over(top: string, base: string): string {
  const [r, g, b, a] = parseColor(top);
  const [R, G, B, A] = parseColor(base);
  if (A !== 1) throw new Error(`base is not solid: ${base}`);
  const mix = (x: number, y: number) => Math.round(x * a + y * (1 - a));
  return `rgb(${mix(r, R)}, ${mix(g, G)}, ${mix(b, B)})`;
}

function luminance(value: string): number {
  const [r, g, b, a] = parseColor(value);
  if (a !== 1) throw new Error(`lay ${value} over a solid color first`);
  const [lr, lg, lb] = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

/** The WCAG 2.1 contrast ratio of two solid colors. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
