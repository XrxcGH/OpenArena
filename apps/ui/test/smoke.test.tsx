// A visual smoke test without a browser: every operator page and the first-run wizard render with a stub desk,
// for a new event and an event in progress, and the styles keep to the tokens.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { STARTUP_CREDIT, blankEvent, initialState, type DeskInfo, type OpenArenaState } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { NetworkPicker } from '../src/pages/Displays.js';
import { PAGES } from '../src/pages/index.js';
import { GROUNDWORK_MARK_PATHS, OPENARENA_MARK_CORNERS } from '../src/shell/brand.js';
import { Card } from '../src/shell/pageKit.js';
import { restartNoticeText } from '../src/shell/status.js';
import { StatusBar } from '../src/shell/StatusBar.js';
import { EventFields, Wizard } from '../src/wizard/Wizard.js';

// About reads the desktop bridge; the test runs in Node, where there is no window.
(globalThis as { window?: unknown }).window ??= {};

const GIB = 1024 ** 3;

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
    adminCode: { set: true, isDefault: false },
    roles: [{ role: 'admin', label: 'Admin', sessions: 1 }],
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
      restartReasons: [],
    },
    sources: [{ id: 'field', name: 'Field', kind: 'field', state: 'live', says: 'Connected', lastGoodAt: null, eventsPerMinute: 3, errors10m: 0, domains: ['match'] }],
    health: { startedAt: '2026-01-01T00:00:00Z', lastSeq: 10, logOk: true, loopLagMs: 1, maxLoopLagMs: 4, diskFreeBytes: 50 * GIB, diskTotalBytes: 100 * GIB, screensConnected: 2, lastBackupAt: null, restarts: 0 },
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
  return { desk, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };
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
  const up = { kind: 'up' as const, state: eventState() };
  const render = (desk: DeskInfo) => renderToString(<StatusBar status={up} desk={desk} />).replace(/<!-- -->/g, '');

  const health = (over: Partial<DeskInfo['health']>) => ({ ...stubDesk().health, ...over });

  it('shows free disk space in GB, never as a share of the drive', () => {
    const fine = render(stubDesk({ health: health({ diskFreeBytes: 50 * GIB, diskTotalBytes: 950 * GIB }) }));
    expect(fine).toContain('Disk 50 GB free');
    expect(fine).not.toMatch(/Disk \d+%/);
    expect(fine).not.toContain('badge warn');
    // 4 GB on a 950 GB drive was "Disk 0% free" in beta 2; it has room for many event days.
    expect(render(stubDesk({ health: health({ diskFreeBytes: 4 * GIB, diskTotalBytes: 950 * GIB }) }))).toContain('Disk 4.0 GB free');
  });

  it('shows a low disk once, as its own warning chip', () => {
    const low = render(stubDesk({ health: health({ diskFreeBytes: 1.2 * GIB }) }));
    expect(low.match(/<\/svg> Disk low: 1\.2 GB free/g)).toHaveLength(1);
    expect(low.match(/1\.2 GB/g)).toHaveLength(2); // the chip, and the screen reader's fault line
    expect(low).toContain('<span class="sr-only" role="status">Disk low: 1.2 GB free.</span>');
  });

  it('keeps the disk warning while another fault is up', () => {
    const both = render(stubDesk({ health: health({ logOk: false, diskFreeBytes: 1.2 * GIB }) }));
    expect(both).toContain('</svg> Log not writing');
    expect(both).toContain('</svg> Disk low: 1.2 GB free');
    expect(both).not.toContain('Saving works');
    expect(both).toContain('Log not writing. Disk low: 1.2 GB free.');
  });

  it('keeps the disk warning while a restart is needed, and leaves the restart to the notice', () => {
    const lan = { ...stubDesk().lan, restartNeeded: true, restartReasons: ['network' as const] };
    const html = render(stubDesk({ lan, health: health({ diskFreeBytes: 1.2 * GIB }) }));
    expect(html).toContain('</svg> Disk low: 1.2 GB free');
    expect(html).not.toContain('Restart needed');
    expect(render(stubDesk({ lan, wizard: { needed: true, missing: [] } }))).not.toContain('Restart needed');
  });
});

describe('restart notice', () => {
  it('says which change a restart is for', () => {
    expect(restartNoticeText(['network'])).toBe('The networks changed on the Displays page. Restart OpenArena between matches to serve them.');
    expect(restartNoticeText(['port'])).toBe('The port changed on the Displays page. Restart OpenArena between matches to use it.');
    expect(restartNoticeText(['networkBack'])).toBe('A network OpenArena was set to serve is back on this computer. Restart OpenArena between matches to serve screens on it.');
    expect(restartNoticeText(['event'])).toBe('Setup changed the event. Restart OpenArena between matches to open its event log.');
  });

  it('names each change once, then says to restart once', () => {
    expect(restartNoticeText(['network', 'port'])).toBe('The networks changed on the Displays page. The port changed on the Displays page. Restart OpenArena between matches to use these changes.');
  });

  it('falls back to the general sentence for a core that sends no reasons', () => {
    expect(restartNoticeText(undefined)).toBe('This change takes effect when OpenArena restarts. Press Restart OpenArena now, between matches.');
    expect(restartNoticeText([])).toBe(restartNoticeText(undefined));
  });

  it('writes every notice without dashes', () => {
    for (const r of ['network', 'port', 'networkBack', 'event'] as const) expect(restartNoticeText([r])).not.toMatch(/[\u2013\u2014]/);
  });
});

describe('networks and tablets', () => {
  it('lists a saved network that is gone from this computer, so it can be unchecked', () => {
    const desk = stubDesk({ app: { port: 8720, bindings: [{ address: '127.0.0.1', category: 'production' }, { address: '10.9.9.9', category: 'production' }], experimental: { ftcRobotControlUnverified: false } } as DeskInfo['app'] });
    const html = renderToString(
      <DeskContext.Provider value={ctx(desk)}>
        <NetworkPicker />
      </DeskContext.Provider>,
    ).replace(/<!-- -->/g, '');
    expect(html).toMatch(/<input type="checkbox" id="net-10\.9\.9\.9" checked=""/);
    expect(html).toContain('<strong class="mono">10.9.9.9</strong> <span class="muted">Not on this computer now</span>');
    expect(html).toContain('Uncheck a network that is not on this computer now, then save.');
    // A network that is on this computer gets no such row or hint.
    const fine = renderToString(
      <DeskContext.Provider value={ctx(stubDesk())}>
        <NetworkPicker />
      </DeskContext.Provider>,
    );
    expect(fine).not.toContain('Not on this computer now');
  });

  it('says on the Overview why a picked network is not serving, and keeps Go to Displays with each state', () => {
    const Overview = PAGES.find((p) => p.id === 'overview')!.component;
    const page = (desk: DeskInfo) =>
      renderToString(
        <DeskContext.Provider value={ctx(desk)}>
          <Overview state={eventState()} />
        </DeskContext.Provider>,
      );
    const none = page(stubDesk({ lan: { ...stubDesk().lan, endpoints: [] } }));
    expect(none).toContain('Serving this computer only');
    expect(none).toMatch(/<div class="empty-actions"><button type="button" class="btn">Go to Displays<\/button><\/div>/);
    const failing = page(stubDesk({ lan: { ...stubDesk().lan, endpoints: [{ address: '10.9.9.9', category: 'production', url: 'https://10.9.9.9:8720/', listening: false, problem: 'The network is gone.' }] } }));
    expect(failing).not.toContain('Serving this computer only');
    expect(failing).toContain('cd-callout err');
    expect(failing).toContain('The network is gone.');
    expect(failing).toContain('Go to Displays');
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
    // The backdrop is fixed to the window; under the 1080 px cap it would dim and block only the middle of it.
    const kit = readFileSync(join(src, 'styles', 'kit.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const capped = [...kit.matchAll(/([^{}]+)\{[^}]*max-width:\s*var\(--page-max/g)].map((m) => m[1]!.trim());
    expect(capped.length).toBeGreaterThan(0);
    for (const sel of capped) if (sel.startsWith('.page')) expect(sel, sel).toContain(':not(.modal-backdrop)');
  });

  it('center the page column, so a wide window has no empty strip on one side', () => {
    const kit = readFileSync(join(src, 'styles', 'kit.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = /\.page:not\(\.fill\) > :not\(\.modal-backdrop\) \{([^}]*)\}/.exec(kit)?.[1] ?? '';
    expect(rule).toMatch(/max-width:\s*var\(--page-max, 1080px\)/);
    expect(rule).toMatch(/margin-inline:\s*auto/);
    // With auto margins a column flex item stops stretching; width 100% keeps it at the column's width.
    expect(rule).toMatch(/width:\s*100%/);
  });

  it('give peer cards one height, choice rows a panel surface, and Stop All the full column', () => {
    const app = readFileSync(join(src, 'styles', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = (css: string, sel: string) => new RegExp(`(?:^|\\n)${sel.replace(/[.()]/g, '\\$&')} \\{([^}]*)\\}`).exec(css)?.[1] ?? '';
    expect(rule(app, '.cards')).toMatch(/align-items:\s*stretch/);
    expect(rule(app, '.choice')).toMatch(/background:\s*var\(--panel-2\)/);
    expect(rule(app, '.choice')).not.toMatch(/--bg-2|--border-input/);
    const robot = readFileSync(join(src, 'pages', 'Robot.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const stop = rule(robot, '.robot-panel .stop-all');
    expect(stop).toMatch(/min-height:\s*var\(--target-stop-all\)/);
    expect(stop).toMatch(/width:\s*100%/);
    expect(stop).not.toMatch(/max-width/);
  });

  it('honor reduced motion', () => {
    const all = readdirSync(join(src, 'styles')).map((f) => readFileSync(join(src, 'styles', f), 'utf8')).join('\n') + tokens;
    expect(all).toContain('prefers-reduced-motion');
  });
});
