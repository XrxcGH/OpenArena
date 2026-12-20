// A visual smoke test without a browser: every operator page and the first-run wizard render with a stub desk,
// for a new event and an event in progress, and the styles keep to the tokens.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { blankEvent, initialState, type DeskInfo, type OpenArenaState } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { PAGES } from '../src/pages/index.js';
import { Wizard } from '../src/wizard/Wizard.js';

// About reads the desktop bridge; the test runs in Node, where there is no window.
(globalThis as { window?: unknown }).window ??= {};

function stubDesk(over: Partial<DeskInfo> = {}): DeskInfo {
  const event = { ...blankEvent(), eventKey: 'fixture-scrim', name: 'Fixture scrimmage', shortName: 'Fixture', programId: 'ftc', wizardCompletedAt: '2026-01-01T00:00:00Z' };
  return {
    version: '0.0.0-test',
    dataDir: 'data',
    event,
    teams: [{ number: '99901', displayName: 'Fixture Team', shortName: 'Fixture', pronunciation: '', city: '', region: '', pitLocation: '' }],
    programs: [{ programId: 'ftc', displayName: 'FTC', fieldSystems: [], teamNumberRule: 'digits', teamNumberPattern: '^\\d+$' }],
    packs: [],
    app: { port: 8720, bindings: [], experimental: { ftcRobotControlUnverified: false } },
    roles: [{ role: 'admin', label: 'Admin', codeSet: true, sessions: 1 }],
    session: { role: 'admin', expiresAt: '2026-01-02T00:00:00Z' },
    sessions: [],
    lockouts: [],
    lan: {
      port: 8720,
      loopbackUrl: 'http://127.0.0.1:8720/',
      endpoints: [{ address: '10.0.0.2', category: 'production', url: 'https://10.0.0.2:8720/', listening: true, problem: null }],
      interfaces: [{ name: 'Ethernet', address: '10.0.0.2', looksLikeField: false }],
      tls: { serverFingerprint: 'AA:BB', caFingerprint: 'CC:DD', createdAt: null, expiresAt: null },
      restartNeeded: false,
    },
    sources: [{ id: 'field', name: 'Field', kind: 'field', state: 'live', says: 'Connected', lastGoodAt: null, eventsPerMinute: 3, errors10m: 0, domains: ['match'] }],
    health: { startedAt: '2026-01-01T00:00:00Z', lastSeq: 10, logOk: true, loopLagMs: 1, maxLoopLagMs: 4, diskFreeBytes: 50, diskTotalBytes: 100, screensConnected: 2, lastBackupAt: null, restarts: 0 },
    wizard: { needed: false, missing: [] },
    ...over,
  } as DeskInfo;
}

function eventState(): OpenArenaState {
  const s = initialState();
  s.mode = { fieldMode: 'allInOne', fieldSystem: null, official: false, changedAt: null };
  s.teams = { byNumber: { '99901': { number: '99901', displayName: 'Fixture Team', shortName: 'Fixture', pronunciation: '', city: '', region: '', pitLocation: '' } }, order: ['99901'] };
  return s;
}

function ctx(desk: DeskInfo): DeskContextValue {
  return { desk, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {} };
}

describe('operator pages', () => {
  it.each(PAGES.map((p) => [p.id, p] as const))('%s renders for a new event and an event in progress', (_id, p) => {
    const Page = p.component;
    for (const [state, desk] of [
      [initialState(), stubDesk({ teams: [], sources: [], lan: { ...stubDesk().lan, endpoints: [] } })],
      [eventState(), stubDesk()],
    ] as const) {
      const html = renderToString(
        <DeskContext.Provider value={ctx(desk)}>
          <Page state={state} />
        </DeskContext.Provider>,
      );
      expect(html.length).toBeGreaterThan(100);
      // No inline colors: every color comes from the tokens.
      expect(html).not.toMatch(/style="[^"]*#[0-9a-fA-F]{3,8}/);
      expect(html).not.toMatch(/\u2014|\u2013/);
    }
  });

  it('the first-run wizard renders', () => {
    const desk = stubDesk({ event: null, wizard: { needed: true, missing: ['adminCode'] } });
    const html = renderToString(
      <DeskContext.Provider value={ctx(desk)}>
        <Wizard />
      </DeskContext.Provider>,
    );
    expect(html).toContain('wizard');
  });

  it('About credits Groundwork and shows the OpenArena tile', () => {
    const About = PAGES.find((p) => p.id === 'about')!.component;
    const html = renderToString(
      <DeskContext.Provider value={ctx(stubDesk())}>
        <About state={eventState()} />
      </DeskContext.Provider>,
    );
    expect(html).toMatch(/about-tile[^>]*>O</);
    expect(html).toContain('Groundwork Robotics');
  });
});

describe('styles', () => {
  const src = join(__dirname, '..', 'src');
  const tokens = readFileSync(join(__dirname, '..', '..', '..', 'surfaces', 'shared', 'brand', 'tokens.css'), 'utf8');

  it("use Kinetic's corner radii", () => {
    const radius = (name: string) => new RegExp(`--${name}:\\s*([^;]+);`).exec(tokens)?.[1]?.trim();
    expect([radius('radius-xs'), radius('radius-sm'), radius('radius-md'), radius('radius'), radius('radius-lg'), radius('radius-pill')]).toEqual(['6px', '8px', '10px', '12px', '16px', '999px']);
  });

  it('take every color from the tokens', () => {
    const files = [join(src, 'styles', 'app.css'), join(src, 'styles', 'pageKit.css'), join(src, 'pages', 'Robot.css'), join(src, 'pages', 'allinone', 'allinone.css')];
    for (const f of files) {
      const css = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [], f).toEqual([]);
    }
  });

  it('honor reduced motion', () => {
    const all = readdirSync(join(src, 'styles')).map((f) => readFileSync(join(src, 'styles', f), 'utf8')).join('\n') + tokens;
    expect(all).toContain('prefers-reduced-motion');
  });
});
