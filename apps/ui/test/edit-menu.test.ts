// Edit, Paste: the desktop app pastes, because a page may not read the clipboard by itself.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildMenus } from '../src/shell/menus.js';

class Field {
  disabled = false;
  readOnly = false;
  focus = vi.fn();
}

function paste(field: Field | null, bridge?: { paste(): Promise<void> }) {
  vi.stubGlobal('HTMLInputElement', Field);
  vi.stubGlobal('HTMLTextAreaElement', class {});
  vi.stubGlobal('document', { activeElement: field });
  vi.stubGlobal('window', bridge ? { openarena: { desktop: bridge } } : {});
  const menus = buildMenus({ inShell: true, theme: 'dark', colors: 'iris', collapsed: false, scale: 1, emergencyUp: false, matchRunning: false, go: () => {}, setTheme: () => {}, restartCore: async () => {}, openEmergency: () => {}, openStatusCard: () => {}, eventItems: [] });
  return menus.find((m) => m.id === 'edit')!.items().find((e) => 'label' in e && e.label === 'Paste') as { onSelect(): void; disabled?: boolean; desc?: string };
}

describe('Paste in the Edit menu', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('gives the field the focus back and asks the desktop app to paste', () => {
    const field = new Field();
    const asked = vi.fn(async () => expect(field.focus).toHaveBeenCalled());
    const item = paste(field, { paste: asked });
    expect(item.disabled).toBe(false);
    item.onSelect();
    expect(asked).toHaveBeenCalledOnce();
  });

  it('is off without a text field, and in a browser names the keys', () => {
    expect(paste(null, { paste: async () => {} }).disabled).toBe(true);
    expect(paste(new Field())).toMatchObject({ disabled: true, desc: 'Press Ctrl+V in this browser' });
  });
});
