// Field tools and Join codes render in Node, with and without the desktop bridge, with the copy the shop test reads.
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { initialState, type DeskInfo, type OpenArenaState } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { FieldToolsPage } from '../src/pages/FieldTools.js';
import { PAGES } from '../src/pages/index.js';
import { JoinPage } from '../src/pages/Join.js';
import { printRequest, printTabUrl } from '../src/lib/printTab.js';

const w = globalThis as { window?: { openarena?: unknown; location?: unknown } };
w.window ??= {};

function desk(endpoints: DeskInfo['lan']['endpoints']): DeskInfo {
  return { lan: { endpoints, tls: { caFingerprint: '', serverFingerprint: '', expiresAt: null } }, wizard: { needed: false, missing: [] } } as unknown as DeskInfo;
}

function ctx(d: DeskInfo, running?: number): DeskContextValue {
  return { desk: d, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: Boolean(running), running: running ?? null };
}

function render(node: JSX.Element, d: DeskInfo, running?: number): string {
  return renderToString(<DeskContext.Provider value={ctx(d, running)}>{node}</DeskContext.Provider>);
}

function oneField(): OpenArenaState {
  const s = initialState();
  s.event.settings = { fields: [{ fieldId: '1', label: 'Field 1' }] } as unknown as OpenArenaState['event']['settings'];
  return s;
}

const LISTENING = [{ address: '10.0.0.2', category: 'production', url: 'https://10.0.0.2:8720/', listening: true, problem: null }] as DeskInfo['lan']['endpoints'];

describe('field tools pages', () => {
  it('are registered in Setup and Run', () => {
    expect(PAGES.find((p) => p.id === 'join')?.section).toBe('Setup');
    expect(PAGES.find((p) => p.id === 'fieldtools')?.section).toBe('Run');
  });

  it('Field tools in a browser: keys, no Stop All key, and the gamepad never carries Stop All', () => {
    delete w.window!.openarena;
    const html = render(<FieldToolsPage state={oneField()} />, desk([]));
    expect(html).toContain('Keys act on Field 1.');
    expect(html).toContain('Open OpenArena from the desktop app to set a Stop All key.');
    expect(html).toContain('Stop All: no key. Use the Stop All button at the top right.');
    expect(html).toContain('it cannot press Stop All');
    expect(html).toContain('Ctrl+Enter');
    expect(html).not.toMatch(/\u2014|\u2013/);
  });

  it('Field tools in the desktop app renders while it reads the key', () => {
    const snap = Promise.resolve({ state: 'off', accelerator: null, says: null });
    w.window!.openarena = { desktop: { version: 't', platform: 'win32', stop: async () => {}, stopKey: { get: () => snap, learn: () => snap, arm: () => snap, test: () => snap, off: () => snap, onPressed: () => () => {} } } };
    const html = render(<FieldToolsPage state={oneField()} />, desk([]));
    expect(html).toContain('Stop All key');
    expect(html).toContain('Always use the Stop All button at the top right first. A key is only an extra.');
    delete w.window!.openarena;
  });

  it('Field tools on an FRC event says Stop match, and never that the key stops robots', () => {
    delete w.window!.openarena;
    const frc = { ...desk([]), event: { programId: 'frc' }, programs: [{ programId: 'frc', robotControl: { offered: false, notOffered: { title: 'Robot control is not offered for FRC', body: ['Teams use their own Driver Stations.'] } } }] } as unknown as DeskInfo;
    const html = render(<FieldToolsPage state={oneField()} />, frc);
    expect(html).toContain('Stop match key');
    expect(html).toContain('it stops the match clock only. It does not stop robots.');
    expect(html).toContain('Stop match: no key. Use the Stop match button at the top right.');
    expect(html).not.toContain('Stop All');
    expect(render(<FieldToolsPage state={oneField()} />, frc, 1)).toBe(html);

    // Two matches run: the same words as on the button.
    const two = render(<FieldToolsPage state={oneField()} />, frc, 2);
    expect(two).toContain('Stop 2 matches key');
    expect(two).toContain('the same press as the Stop 2 matches button at the top right: it stops the match clocks only.');
    expect(two).toContain('Stop 2 matches: no key. Use the Stop 2 matches button at the top right.');
    expect(two).toContain('it cannot press Stop 2 matches');
    expect(two).not.toContain('Stop match');
    expect(render(<FieldToolsPage state={oneField()} />, desk([]), 2)).not.toMatch(/Stop (2 )?match/);
  });

  it('Join codes with no network sends the operator to Displays', () => {
    const html = render(<JoinPage state={oneField()} />, desk([]));
    expect(html).toContain('Go to Displays');
    expect(html).not.toContain('class="qr"');
  });

  it('Join codes at an event with a crew offers no plain scorer code, and points to Crew', () => {
    const s = oneField();
    s.event.settings!.scorerStations = [{ stationId: 'red', label: 'Red', side: 'red' }] as never;
    expect(render(<JoinPage state={s} />, desk(LISTENING))).toContain('Red scorer');
    s.crew = { setup: {} } as never;
    const html = render(<JoinPage state={s} />, desk(LISTENING));
    expect(html).not.toContain('Red scorer');
    expect(html).toContain('Go to Crew');
  });

  it('Join codes never opens a print window from the desk page, only from a tab made for it', () => {
    const page = () => render(<JoinPage state={oneField()} />, desk(LISTENING));
    expect(page()).toContain('>Open a tab to print<');
    expect(page()).not.toContain('>Print<');
    const url = printTabUrl('10.0.0.2', '1', 'Gym 2');
    expect(printRequest(url.slice(url.indexOf('?')))).toEqual({ address: '10.0.0.2', fieldId: '1', name: 'Gym 2' });
    expect(printRequest('')).toBeNull();
    w.window!.location = { search: '?print=join' };
    expect(page()).toContain('>Print<');
    delete w.window!.location;
  });

  it('Join codes draws the certificate and the screens, and no code in any address', () => {
    const html = render(<JoinPage state={oneField()} />, desk(LISTENING));
    expect(html).toContain('Trust the certificate');
    expect(html).toContain('Audience display');
    expect(html).toContain('Robot control and the operator view open only on this computer, so they have no join code.');
    expect(html).not.toMatch(/token=|code=|session=/);
    expect(html).not.toMatch(/\u2014|\u2013/);
  });
});
