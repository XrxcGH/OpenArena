/**
 * The event theme on display surfaces: theme-boot.js picks it before the
 * first frame, event-theme.js applies the event's choice from public state,
 * and only the audience display, the pit, and the field timer paint the glow.
 */
import { describe, expect, it } from 'vitest';
import { EVENT_THEME_KEY, applyEventTheme, eventThemeOf } from '../shared/event-theme.js';
import { read, rulesFor } from './css.js';

const BOOT = read('shared/theme-boot.js');

/** Runs theme-boot.js against fake browser objects and returns the html attributes it set. */
function boot(search: string, saved: string | null | 'throw'): Record<string, string> {
  const attrs: Record<string, string> = {};
  const document = { documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v) } };
  const localStorage = {
    getItem: () => {
      if (saved === 'throw') throw new Error('storage is off');
      return saved;
    },
  };
  new Function('document', 'localStorage', 'location', BOOT)(document, localStorage, { search });
  return attrs;
}

/** A fake html element and storage for applyEventTheme. */
function fakes(attr: string | null, saved: string | null, throws = false) {
  const root = { value: attr, sets: 0, getAttribute: () => root.value, setAttribute: (_k: string, v: string) => ((root.value = v), (root.sets += 1)) };
  const storage = {
    value: saved,
    sets: 0,
    getItem: () => {
      if (throws) throw new Error('storage is off');
      return storage.value;
    },
    setItem: (_k: string, v: string) => ((storage.value = v), (storage.sets += 1)),
  };
  return { root, storage };
}

describe('theme-boot.js', () => {
  it('opens in Iris on a fresh screen, with no station plate flag', () => {
    expect(boot('', null)).toEqual({ 'data-event-theme': 'iris' });
  });

  it('opens in the theme this screen last saw', () => {
    expect(boot('', 'graphite')['data-event-theme']).toBe('graphite');
  });

  it('lets ?theme= win over the saved theme, and ignores a theme it does not know', () => {
    expect(boot('?theme=iris', 'graphite')['data-event-theme']).toBe('iris');
    expect(boot('?theme=bogus', 'graphite')['data-event-theme']).toBe('graphite');
  });

  it('opens in Iris when storage throws', () => {
    expect(boot('', 'throw')['data-event-theme']).toBe('iris');
  });

  it('reads the same key event-theme.js saves', () => {
    expect(BOOT).toContain(EVENT_THEME_KEY);
  });
});

describe('eventThemeOf', () => {
  const none = new URLSearchParams('');
  it('is Iris unless the event picked Graphite, and ?theme= wins', () => {
    expect(eventThemeOf(undefined, none)).toBe('iris');
    expect(eventThemeOf({ theme: 'graphite' }, none)).toBe('graphite');
    expect(eventThemeOf({ theme: 'graphite' }, new URLSearchParams('theme=iris'))).toBe('iris');
    expect(eventThemeOf({ theme: 'purple' }, none)).toBe('iris');
  });
});

describe('applyEventTheme', () => {
  it("sets the attribute and saves the event's choice, not the override", () => {
    const { root, storage } = fakes('iris', null);
    applyEventTheme('iris', 'graphite', root, storage);
    expect(root.value).toBe('iris');
    expect(storage.value).toBe('graphite');
    applyEventTheme('graphite', 'graphite', root, storage);
    expect(root.value).toBe('graphite');
  });

  it('writes nothing again when nothing changed', () => {
    const { root, storage } = fakes('graphite', 'graphite');
    applyEventTheme('graphite', 'graphite', root, storage);
    expect(root.sets).toBe(0);
    expect(storage.sets).toBe(0);
  });

  it('does not throw when storage does', () => {
    const { root, storage } = fakes('iris', null, true);
    expect(() => applyEventTheme('graphite', 'graphite', root, storage)).not.toThrow();
    expect(root.value).toBe('graphite');
  });
});

describe('pages', () => {
  it('boot the theme before the body on the audience display, the pit, and the field timer', () => {
    for (const dir of ['display', 'pit', 'timer']) {
      const html = read(`${dir}/index.html`);
      expect(html.indexOf('/s/shared/theme-boot.js'), dir).toBeGreaterThan(0);
      expect(html.indexOf('/s/shared/theme-boot.js'), dir).toBeLessThan(html.indexOf('<body'));
    }
  });

  it('boot the theme on the test card', () => {
    expect(read('testcard/index.html')).toContain('/s/shared/theme-boot.js');
  });

  it('keep the emergency and standby plates opaque', () => {
    const css = read('shared/surface.css');
    expect(rulesFor(css, '.fs-standby')).toMatch(/background-color:\s*var\(--theme-surface\)/);
    expect(rulesFor(css, '.fs-emergency')).toMatch(/background:\s*var\(--emergency-fill\)/);
  });
});
