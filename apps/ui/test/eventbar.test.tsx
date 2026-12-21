// The event bar keeps Emergency and Stop All in place: they sit outside the fitted part (the only part that clips),
// Stop All is always there in a slot that keeps its width, and the Emergency label never changes with state.
// Vitest runs in Node with no layout engine, so the geometry is checked through the markup and the CSS that set it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { blankEvent, initialState, type DeskInfo, type OpenArenaState } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { EventBar } from '../src/shell/EventBar.js';

function stubDesk(robot: boolean): DeskInfo {
  const event = { ...blankEvent(), eventKey: 'fixture-scrim', name: 'Fixture scrimmage with a long name for the bar', shortName: 'Fixture', programId: 'ftc' };
  return {
    version: '0.0.0-test',
    event,
    teams: [],
    programs: [],
    packs: [],
    app: { port: 8720, bindings: [], experimental: { ftcRobotControlUnverified: robot } },
    sources: [],
  } as unknown as DeskInfo;
}

function stubState(emergency: boolean): OpenArenaState {
  const s = initialState();
  s.mode = { fieldMode: 'allInOne', fieldSystem: null, official: false, changedAt: null };
  if (emergency) s.alerts.emergency = { kind: 'hold', message: 'Hold', raisedBy: 'admin', raisedAt: '2026-01-01T00:00:00Z', eventId: 'e1' };
  return s;
}

function render(robot: boolean, emergency: boolean): string {
  const desk = stubDesk(robot);
  const value: DeskContextValue = { desk, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };
  return renderToString(
    <DeskContext.Provider value={value}>
      <EventBar state={stubState(emergency)} desk={desk} now={new Date('2026-01-01T16:15:00Z')} theme="dark" onTheme={() => {}} onEmergency={() => {}} />
    </DeskContext.Provider>,
  );
}

/** The markup of the div that opens at `at`, through its matching close. */
function divAt(html: string, at: number): string {
  const tag = /<\/?div\b[^>]*>/g;
  tag.lastIndex = at;
  let depth = 0;
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    depth += m[0].startsWith('</') ? -1 : 1;
    if (depth === 0) return html.slice(at, m.index + m[0].length);
  }
  throw new Error('unbalanced markup');
}

function cssRule(css: string, selector: string): string {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf('}', at));
}

describe('event bar', () => {
  // useFitLevel's layout effects do nothing in a server render; React warns once per render.
  beforeAll(() => {
    const error = console.error.bind(console);
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      if (typeof args[0] === 'string' && args[0].includes('useLayoutEffect does nothing on the server')) return;
      error(...args);
    });
  });

  it('keeps Emergency and Stop All outside the fitted part, at the far right', () => {
    const html = render(true, false);
    const fit = divAt(html, html.indexOf('<div class="connbar-fit"'));
    expect(fit).not.toContain('Emergency');
    expect(fit).not.toContain('Stop All');
    const after = html.slice(html.indexOf(fit) + fit.length);
    expect(after.indexOf('! Emergency')).toBeGreaterThanOrEqual(0);
    expect(after.indexOf('Stop All')).toBeGreaterThan(after.indexOf('! Emergency'));
  });

  it('shows Stop All whether or not robot control is on, in a slot that keeps its width', () => {
    expect(render(true, false)).toContain('Stop All');
    const off = render(false, false);
    expect(off).toContain('Stop All');
    expect(off).toContain('data-slot="stop-all"');
    const css = readFileSync(join(__dirname, '..', 'src', 'styles', 'app.css'), 'utf8');
    expect(cssRule(css, '.connbar-stop-slot')).toMatch(/min-width:\s*calc\(1px \+ var\(--space-2\) \+ var\(--stop-all-w\)\)/);
    expect(cssRule(css, '.connbar-stop-all')).toMatch(/min-width:\s*var\(--stop-all-w\)/);
  });

  it('shows the short mode word, and leaves the event and the all-in-one field words to the other bars', () => {
    const html = render(false, false);
    expect(html).toMatch(/<span class="badge info mode-badge" title="All-in-one: OpenArena scores this event">All-in-one<\/span>/);
    expect(html).not.toContain('Fixture scrimmage');
    expect(html).not.toContain('fixture-scrim');
    expect(html).not.toContain('Field: ');
  });

  it('lets only the fitted part shrink and clip', () => {
    const css = readFileSync(join(__dirname, '..', 'src', 'styles', 'app.css'), 'utf8');
    const fit = cssRule(css, '.connbar-fit');
    expect(fit).toMatch(/flex:\s*1 1 0/);
    expect(fit).toMatch(/min-width:\s*0/);
    expect(fit).toMatch(/overflow:\s*hidden/);
  });

  it('keeps the Emergency label in both states and says what it opens', () => {
    const down = render(false, false);
    const up = render(false, true);
    for (const html of [down, up]) expect(html).toMatch(/<button[^>]*connbar-emergency[^>]*>! Emergency<\/button>/);
    expect(down).toContain('Opens the dialog to raise the emergency banner.');
    expect(up).toContain('The emergency banner is up. Opens the dialog to clear it.');
  });
});
