// Settings, Updates: every state in words, what each button may do, and the line a plain browser gets.
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initialState, type DeskInfo } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { UpdateCard, UpdateCardView, UpdateQuestion, type UpdateActions } from '../src/shell/UpdateCard.js';

const NOW = Date.parse('2027-01-10T18:00:00Z');
const act: UpdateActions = { check: () => undefined, load: () => undefined, now: () => undefined, whatsNew: () => undefined, set: () => undefined };
const view = (over: Partial<OpenArenaUpdateView> = {}): OpenArenaUpdateView => ({ version: '0.1.0-beta.12', newest: '0.1.0-beta.13', checkedAt: '2027-01-10T17:00:00Z', state: 'ready', percent: null, paused: false, waitsFor: null, says: null, auto: true, byItself: true, betas: true, backsUp: true, ...over });
const card = (over: Partial<OpenArenaUpdateView> = {}, blocked: string | null = null) => renderToString(<UpdateCardView view={view(over)} blocked={blocked} act={act} now={NOW} />).replace(/<!-- -->/g, '');
const desk = { desk: { version: '0.1.0-beta.12' } as DeskInfo, toast: () => undefined } as unknown as DeskContextValue;
/** The tag of the button with this label. */
const button = (html: string, label: string) => new RegExp(`<button[^>]*>${label}</button>`).exec(html)?.[0] ?? '';

afterEach(() => vi.unstubAllGlobals());

describe('the Updates card', () => {
  it.each<[Partial<OpenArenaUpdateView>, string, string]>([
    [{ state: 'notChecked', newest: null, checkedAt: null }, 'Not checked yet', 'Not known yet'],
    [{ state: 'checking' }, 'Checking', ''],
    [{ state: 'upToDate', newest: null }, 'Up to date', ''],
    [{ state: 'available', byItself: false, auto: false }, 'New version', 'Nothing installs until you say so.'],
    [{ state: 'loading', percent: 42 }, 'Loading 42%', 'in the background'],
    [{ state: 'loading', percent: 42, paused: true }, 'Paused at 42%', 'waits while a match is on the field'],
    [{ state: 'ready' }, 'Ready', 'installs by itself when you close OpenArena'],
    // A full disk with automatic updates on: it must not say that nothing installs by itself.
    [{ state: 'available', byItself: true, auto: false }, 'New version', 'Press Load the update to download it.</p>'],
    [{ state: 'waits', auto: false, waitsFor: 'A tablet is connected, so the update waits. Close the tablets, then close OpenArena.' }, '>Waits<', 'so the update waits. Press Update now.'],
    [{ state: 'ready', auto: false }, 'Ready', 'installs when you press Update now'],
    [{ state: 'waits' }, 'Waits for the event to end', 'a week after it when matches are left'],
    [{ state: 'waits', waitsFor: 'A tablet is connected, so the update waits.' }, '>Waits<', 'A tablet is connected, so the update waits.'],
    [{ state: 'ready', says: 'OpenArena did not install it the last time.' }, 'Ready', 'OpenArena did not install it the last time.'],
    [{ state: 'failed', says: 'It did not install.' }, 'Failed', 'It did not install.'],
  ])('says what %o means', (over, badge, words) => {
    const html = card(over);
    expect(html).toContain(badge);
    expect(html).toContain(words);
    expect(html).not.toMatch(/[\u2013\u2014]/);
  });

  it('lets a person update only what is loaded, and never with a match on the field', () => {
    expect(button(card(), 'Update now')).not.toContain('aria-disabled');
    expect(button(card({ state: 'waits' }), 'Update now')).not.toContain('aria-disabled');
    expect(button(card({}, 'A match is loaded.'), 'Update now')).toContain('aria-disabled="true"');
    expect(button(card({ state: 'upToDate' }), 'Update now')).toContain('aria-disabled="true"');
    expect(button(card({ state: 'failed' }), 'Load the update')).not.toContain('aria-disabled');
  });

  it('offers no switches on a copy that cannot update itself', () => {
    const html = card({ state: 'notHere', newest: null, says: 'Install a new version by hand.' });
    expect(html).toContain('Install a new version by hand.');
    expect(html).not.toContain('role="switch"');
    expect(html).toContain('What is new');
  });

  it('tells a plain browser that the event computer updates itself', () => {
    vi.stubGlobal('window', {});
    const html = renderToString(<DeskContext.Provider value={desk}><UpdateCard state={initialState()} /></DeskContext.Provider>);
    expect(html).toContain('The event computer updates itself.');
    expect(html).not.toContain('<button');
  });

  it('asks before it stops OpenArena, with a warning during an event and Stop All in reach', () => {
    const ask = (inProgress: boolean, backsUp = true) => renderToString(<DeskContext.Provider value={desk}><UpdateQuestion version="0.1.0-beta.13" inProgress={inProgress} backsUp={backsUp} start={async () => null} onClose={() => undefined} onRefused={() => undefined} /></DeskContext.Provider>);
    expect(ask(true)).toContain('An event is in progress.');
    expect(ask(false)).not.toContain('An event is in progress.');
    expect(ask(false)).toContain('backs up the open event');
    // Nothing is open, or it is still in setup: no backup is promised.
    expect(ask(false, false)).not.toContain('backs up');
  });
});
