/**
 * Window colors for the native title bar buttons and the first paint. They
 * mirror --titlebar-bg, --titlebar-text, and --bg in
 * surfaces/shared/brand/tokens.css (a test keeps them in step). The title bar
 * is neutral in both themes, never accent-colored.
 */

export type Theme = 'dark' | 'light';

export const TITLEBAR_HEIGHT = 40;

export const TITLEBAR_COLORS: Record<Theme, { color: string; symbolColor: string; height: number }> = {
  dark: { color: '#111418', symbolColor: '#f7f4ef', height: TITLEBAR_HEIGHT },
  light: { color: '#eae5dc', symbolColor: '#1c2126', height: TITLEBAR_HEIGHT },
};

/** The window background before the UI paints: Graphite in dark, Paper in light. */
export const WINDOW_BACKGROUND: Record<Theme, string> = {
  dark: '#1c2126',
  light: '#f7f4ef',
};

/** A plain page for the moments the UI is not up (starting, restarting, a start failure), in the brand's look. */
export function standbyHtml(title: string, body: string, theme: Theme): string {
  const dark = theme === 'dark';
  const bg = WINDOW_BACKGROUND[theme];
  const bar = TITLEBAR_COLORS[theme].color;
  const text = dark ? '#f7f4ef' : '#1c2126';
  const muted = dark ? '#b3ada4' : '#575d63';
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Fieldside</title>
<style>
html,body{margin:0;height:100%;background:${bg};color:${text};font-family:'Segoe UI',system-ui,sans-serif}
.bar{height:${TITLEBAR_HEIGHT}px;background:${bar};-webkit-app-region:drag;display:flex;align-items:center;padding-left:12px;gap:8px;font-size:13px;font-weight:600}
.bar svg{width:20px;height:20px;color:${dark ? '#a98cd1' : '#6b4a94'}}
main{display:grid;place-content:center;justify-items:center;gap:12px;height:calc(100% - ${TITLEBAR_HEIGHT}px);padding:0 32px;text-align:center}
h1{font-size:22px;font-weight:800;margin:0;letter-spacing:-0.01em}
p{margin:0;max-width:640px;color:${muted};line-height:1.5}
.line{margin-top:24px;font-family:Consolas,monospace;font-size:11px;letter-spacing:.15em;color:${muted};display:flex;gap:10px;align-items:center}
.line svg{width:18px;height:18px;color:${text}}
</style>
<div class="bar">${MARK}Fieldside</div>
<main><h1>${esc(title)}</h1><p>${esc(body)}</p><div class="line">${MARK}A GROUNDWORK ROBOTICS PROJECT</div></main></html>`;
}

const MARK = `<svg viewBox="0 0 100 100" aria-hidden="true"><g stroke="currentColor" stroke-width="10" fill="none"><path d="M50,18 V46"/><path d="M5,46 H95"/><path d="M20,64 H80"/><path d="M35,82 H65"/></g></svg>`;
