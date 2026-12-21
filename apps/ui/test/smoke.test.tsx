// A visual smoke test without a browser: every operator page and the first-run wizard render with a stub desk,
// for a new event and an event in progress, and the styles keep to the tokens.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { STARTUP_CREDIT, blankEvent, initialState, type DeskInfo, type OpenArenaState } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { PAGES } from '../src/pages/index.js';
import { GROUNDWORK_MARK_PATHS, OPENARENA_MARK_CORNERS } from '../src/shell/brand.js';
import { Card } from '../src/shell/pageKit.js';
import { StatusBar } from '../src/shell/StatusBar.js';
import { EventFields, Wizard } from '../src/wizard/Wizard.js';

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
    // The endorsement belongs to the startup screen and About, not the wizard (guide 7, checklist 12).
    expect(html).not.toContain('A GROUNDWORK ROBOTICS PROJECT');
  });

  it('leaves the time zone empty until it is picked, and offers this computer\'s zone on a real button', () => {
    const html = renderToString(<EventFields draft={{ ...blankEvent(), timeZone: '' }} set={() => {}} keyLocked={false} />);
    expect(html).not.toMatch(/id="ev-tz"[^>]*placeholder=/);
    expect(html).toMatch(/<button type="button" class="btn small"[^>]*>Use this computer&#x27;s time zone \(/);
  });

  it('puts checkbox on the label, never on the 18 px box', () => {
    for (const p of PAGES) {
      const Page = p.component;
      const html = renderToString(
        <DeskContext.Provider value={ctx(stubDesk({ app: { port: 8720, bindings: [], experimental: { ftcRobotControlUnverified: false } } as DeskInfo['app'] }))}>
          <Page state={eventState()} />
        </DeskContext.Provider>,
      );
      expect(html, p.id).not.toMatch(/<input[^>]*class="checkbox"/);
    }
  });

  it('gives every card title a heading, so each section is in heading navigation', () => {
    const html = renderToString(<Card title="Networks">body</Card>);
    expect(html).toContain('<h2 class="card-title truncate">Networks</h2>');
  });

  it('About credits Groundwork and shows the OpenArena tile', () => {
    const About = PAGES.find((p) => p.id === 'about')!.component;
    const html = renderToString(
      <DeskContext.Provider value={ctx(stubDesk())}>
        <About state={eventState()} />
      </DeskContext.Provider>,
    );
    const tile = /<div class="about-tile"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? '';
    expect(tile).toContain('class="oa-mark"');
    for (const d of OPENARENA_MARK_CORNERS) expect(tile).toContain(`d="${d}"`);
    expect(tile).toContain('class="oa-mark-square"');
    expect(tile).not.toMatch(/>O</);
    expect(html).toContain('Groundwork Robotics');
  });

  it('draws the startup screen as guide 3.3 sets it: the OpenArena mark, a status line, and the credit, with no Groundwork mark', () => {
    const index = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
    const boot = /<div id="boot"[\s\S]*?\n    <\/div>/.exec(index)?.[0] ?? '';
    for (const d of OPENARENA_MARK_CORNERS) expect(boot).toContain(`d="${d}"`);
    expect(boot).toContain(`<div class="credit">${STARTUP_CREDIT}</div>`);
    expect(boot).toContain('<div class="status">');
    expect(index).toMatch(/#boot \.oa-mark \{[^}]*width: 64px; height: 64px;/);
    expect(index).toMatch(/#boot \.credit \{[^}]*bottom: 24px;[^}]*font-size: 12px;/);
    expect(index).not.toContain('GROUNDWORK ROBOTICS PROJECT');
    for (const d of GROUNDWORK_MARK_PATHS) expect(index).not.toContain(d);
    expect(index).toContain('<link rel="icon" href="./openarena-icon.svg"');
  });

  it('animates only the startup mark\'s brackets, and stills them under reduced motion', () => {
    const index = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
    expect(index).toContain('<g class="corners"');
    expect(index).toMatch(/#boot \.oa-mark \.corners \{[^}]*animation: oa-converge 1\.6s ease-in-out infinite;/);
    expect(index).toMatch(/@keyframes oa-converge \{ 0%, 100% \{ transform: scale\(1\.25\); \} 50% \{ transform: scale\(1\); \} \}/);
    expect(index).toMatch(/@media \(prefers-reduced-motion: reduce\) \{ #boot \.oa-mark \.corners \{ animation: none; \} \}/);
  });

  it('gives the desktop standby page the same credit and mark as the startup screen, with no Groundwork mark', () => {
    const standby = readFileSync(join(__dirname, '..', '..', '..', 'surfaces', 'shared', 'standby.html'), 'utf8');
    expect(standby).toContain(`>${STARTUP_CREDIT}</footer>`);
    for (const d of OPENARENA_MARK_CORNERS) expect(standby).toContain(`d="${d}"`);
    for (const d of GROUNDWORK_MARK_PATHS) expect(standby).not.toContain(d);
    expect(standby).not.toContain('GROUNDWORK ROBOTICS PROJECT');
  });
});

describe('status bar', () => {
  // useFitLevel's layout effects do nothing in a server render; React warns once per render.
  beforeAll(() => {
    const error = console.error.bind(console);
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      if (typeof args[0] === 'string' && args[0].includes('useLayoutEffect does nothing on the server')) return;
      error(...args);
    });
  });
  const up = { kind: 'up' as const, state: eventState(), version: '0.0.0-test' };
  const render = (desk: DeskInfo) => renderToString(<StatusBar status={up} desk={desk} />).replace(/<!-- -->/g, '');

  it('shows the disk once: in the fault chip while it is low, as a plain item otherwise', () => {
    const low = render(stubDesk({ health: { ...stubDesk().health, diskFreeBytes: 1, diskTotalBytes: 100 } }));
    expect(low).toContain('! Disk 1% free');
    expect(low).not.toContain('Disk almost full');
    expect(low.match(/Disk 1% free/g)).toHaveLength(1);
    const fine = render(stubDesk());
    expect(fine).toContain('Disk 50% free');
    expect(fine).not.toContain('badge warn');
  });

  it('raises no restart fault during the first-run wizard, which restarts the core when it finishes', () => {
    const lan = { ...stubDesk().lan, restartNeeded: true };
    expect(render(stubDesk({ lan }))).toContain('! Restart needed');
    expect(render(stubDesk({ lan, wizard: { needed: true, missing: [] } }))).not.toContain('Restart needed');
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

  it('keep the page column cap off a dialog the page renders in place', () => {
    // The backdrop is fixed to the window; under the 1080 px cap it would dim and block only the left part of it.
    const kit = readFileSync(join(src, 'styles', 'kit.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const capped = [...kit.matchAll(/([^{}]+)\{[^}]*max-width:\s*var\(--page-max/g)].map((m) => m[1]!.trim());
    expect(capped.length).toBeGreaterThan(0);
    for (const sel of capped) if (sel.startsWith('.page')) expect(sel, sel).toContain(':not(.modal-backdrop)');
  });

  it('honor reduced motion', () => {
    const all = readdirSync(join(src, 'styles')).map((f) => readFileSync(join(src, 'styles', f), 'utf8')).join('\n') + tokens;
    expect(all).toContain('prefers-reduced-motion');
  });
});
