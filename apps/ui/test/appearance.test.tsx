// Appearance: Iris (the default) or Graphite, dark or light, saved per computer and painted before the UI loads.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A <html> element and localStorage, enough for the store and the boot script. */
function fakeDom(saved: Record<string, string> = {}) {
  const attrs = new Map<string, string>();
  const store = new Map(Object.entries(saved));
  const documentElement = {
    style: { colorScheme: '' },
    getAttribute: (k: string) => attrs.get(k) ?? null,
    setAttribute: (k: string, v: string) => void attrs.set(k, v),
  };
  const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  return { attrs, store, document: { documentElement }, localStorage };
}

const bootScript = readFileSync(join(__dirname, '..', 'public', 'theme-boot.js'), 'utf8');
const runBoot = (dom: ReturnType<typeof fakeDom>) => new Function('document', 'localStorage', bootScript)(dom.document, dom.localStorage);

describe('first paint', () => {
  it('paints Iris dark when nothing is saved, and the saved theme and mode otherwise', () => {
    const fresh = fakeDom();
    runBoot(fresh);
    expect([fresh.attrs.get('data-colors'), fresh.attrs.get('data-theme')]).toEqual(['iris', 'dark']);
    const graphite = fakeDom({ 'openarena.colors': 'graphite', 'openarena.theme': 'light' });
    runBoot(graphite);
    expect([graphite.attrs.get('data-colors'), graphite.attrs.get('data-theme')]).toEqual(['graphite', 'light']);
    const junk = fakeDom({ 'openarena.colors': 'purple' });
    runBoot(junk);
    expect(junk.attrs.get('data-colors')).toBe('iris');
  });

  it('paints the Iris window and title bar band before the tokens load, and Graphite when picked', () => {
    const index = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
    expect(index).toContain("html { background: #15101f linear-gradient(#0d0914, #0d0914) top / 100% 40px no-repeat; }");
    expect(index).toContain("html[data-theme='light'] { background: #f6f2fb linear-gradient(#e7def3, #e7def3) top / 100% 40px no-repeat; }");
    expect(index).toContain("html[data-colors='graphite'] { background: #1c2126 linear-gradient(#111418, #111418) top / 100% 40px no-repeat; }");
    expect(index).toContain("html[data-colors='graphite'][data-theme='light'] { background: #f7f4ef linear-gradient(#eae5dc, #eae5dc) top / 100% 40px no-repeat; }");
  });
});

describe('appearance store', () => {
  let dom: ReturnType<typeof fakeDom>;
  const setTheme = vi.fn(async () => {});

  beforeEach(() => {
    vi.resetModules();
    dom = fakeDom();
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('localStorage', dom.localStorage);
    vi.stubGlobal('window', { openarena: { desktop: { setTheme } } });
    setTheme.mockClear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('starts on Iris dark, and saves and paints each change on this computer', async () => {
    const a = await import('../src/shell/appearance.js');
    expect(a.getAppearance()).toEqual({ colors: 'iris', mode: 'dark' });
    a.setColors('graphite');
    expect(dom.attrs.get('data-colors')).toBe('graphite');
    expect(dom.store.get('openarena.colors')).toBe('graphite');
    expect(setTheme).toHaveBeenLastCalledWith('dark', 'graphite');
    a.setMode('light');
    expect(a.getAppearance()).toEqual({ colors: 'graphite', mode: 'light' });
    expect(dom.attrs.get('data-theme')).toBe('light');
    expect(dom.document.documentElement.style.colorScheme).toBe('light');
    expect(setTheme).toHaveBeenLastCalledWith('light', 'graphite');
  });

  it('reads what the boot script put on <html>', async () => {
    dom.attrs.set('data-colors', 'graphite');
    dom.attrs.set('data-theme', 'light');
    const a = await import('../src/shell/appearance.js');
    expect(a.getAppearance()).toEqual({ colors: 'graphite', mode: 'light' });
  });

  it('draws the Settings card with Theme (Iris, Graphite) and Mode (Dark, Light)', async () => {
    const { AppearanceCard } = await import('../src/shell/AppearanceCard.js');
    const html = renderToString(<AppearanceCard />);
    expect(html).toContain('Appearance');
    expect(html).toMatch(/aria-label="Theme"[\s\S]*aria-checked="true"[^>]*>Iris<[\s\S]*aria-checked="false"[^>]*>Graphite</);
    expect(html).toMatch(/aria-label="Mode"[\s\S]*aria-checked="true"[^>]*>Dark<[\s\S]*aria-checked="false"[^>]*>Light</);
    expect(html).not.toMatch(/[\u2013\u2014]/);
  });
});
