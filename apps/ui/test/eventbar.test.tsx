// The event bar keeps Hold event, Stop All, and Emergency in place: they sit outside the fitted part (the only part that clips),
// all three are always there with a width that never changes, and the Emergency label never changes with state.
// Vitest runs in Node with no layout engine, so the geometry is checked through the markup and the CSS that set it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { MATCH_STATE_LABELS, blankEvent, initialState, type DeskInfo, type MatchLevel, type MatchState, type OpenArenaState } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { windowTitle } from '../src/lib/backupCompare.js';
import { EventBar } from '../src/shell/EventBar.js';

function stubDesk(robot: boolean): DeskInfo {
  const event = { ...blankEvent(), eventKey: 'fixture-scrim', name: 'Fixture scrimmage with a long name for the bar', shortName: 'Fixture', programId: 'ftc', timeZone: 'UTC' };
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

interface OnField {
  level: MatchLevel;
  number: number;
  state: MatchState;
}

function stubState(emergency: boolean, onField?: OnField): OpenArenaState {
  const s = initialState();
  s.mode = { fieldMode: 'allInOne', fieldSystem: null, official: false, changedAt: null };
  if (emergency) s.alerts.emergency = { kind: 'hold', message: 'Hold', raisedBy: 'admin', raisedAt: '2026-01-01T00:00:00Z', eventId: 'e1' };
  if (onField) {
    const key = `${onField.level === 'practice' ? 'pm' : 'qm'}${onField.number}`;
    const match = { matchKey: key, level: onField.level, number: onField.number, fieldId: '1', scheduledStart: '', sides: [{ id: 'red', teams: [] }, { id: 'blue', teams: [] }] };
    s.matches = { byKey: { [key]: { match, state: onField.state, isReplay: false, period: null, startedAt: null } }, order: [key], onField: { '1': key } } as unknown as OpenArenaState['matches'];
  }
  return s;
}

function render(robot: boolean, emergency: boolean, onField?: OnField): string {
  const desk = stubDesk(robot);
  const value: DeskContextValue = { desk, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };
  return renderToString(
    <DeskContext.Provider value={value}>
      <EventBar state={stubState(emergency, onField)} desk={desk} now={new Date('2026-01-01T16:15:00Z')} theme="dark" onTheme={() => {}} onEmergency={() => {}} />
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

  it('keeps Hold event, Emergency, and Stop All outside the fitted part, with Stop All last at the far right', () => {
    const html = render(true, false);
    const fit = divAt(html, html.indexOf('<div class="connbar-fit"'));
    expect(fit).not.toContain('Emergency');
    expect(fit).not.toContain('Stop All');
    const after = html.slice(html.indexOf(fit) + fit.length);
    expect(after.indexOf('Hold event')).toBeGreaterThanOrEqual(0);
    expect(after.indexOf('> Emergency')).toBeGreaterThan(after.indexOf('Hold event'));
    expect(after.indexOf('Stop All')).toBeGreaterThan(after.indexOf('> Emergency'));
  });

  it('says KEPT COPY, and since when, while the open event is a folder from before a restore', () => {
    const desk = { ...stubDesk(false), library: { keptCopy: { at: '2026-12-20T18:00:00.000Z' } } } as unknown as DeskInfo;
    const html = renderToString(<EventBar state={stubState(false)} desk={desk} now={new Date('2026-01-01T16:15:00Z')} theme="dark" onTheme={() => {}} onEmergency={() => {}} />);
    const fit = divAt(html, html.indexOf('<div class="connbar-fit"'));
    expect(fit).toContain('KEPT COPY');
    expect(fit).toMatch(/title="This is the event as it was before a restore[^"]*2026/);
    expect(windowTitle(desk.library, 'Matches')).toBe('KEPT COPY · Matches · OpenArena');
    expect(render(true, false)).not.toContain('KEPT COPY');
    expect(windowTitle(stubDesk(true).library, 'Matches')).toBe('Matches · OpenArena');
  });

  it('shows Stop All whether or not robot control is on, in a slot that keeps its width', () => {
    expect(render(true, false)).toContain('Stop All');
    const off = render(false, false);
    expect(off).toContain('Stop All');
    expect(off).toContain('data-slot="stop-all"');
    const css = readFileSync(join(__dirname, '..', 'src', 'styles', 'app.css'), 'utf8');
    expect(cssRule(css, '.connbar-stop-slot')).toMatch(/flex:\s*none/);
    expect(cssRule(css, '.connbar-stop-slot')).toMatch(/z-index:\s*102/);
    expect(cssRule(css, '.connbar-stop-slot .btn')).toMatch(/min-width:\s*152px/);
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
    for (const html of [down, up]) expect(html).toMatch(/<button[^>]*connbar-emergency[^>]*><svg.*?<\/svg> Emergency<\/button>/);
    expect(down).toContain('Opens the dialog to raise the emergency banner.');
    expect(up).toContain('The emergency banner is up. Opens the dialog to change or clear it.');
  });

  it('shows the match on the field with the Matches table state badge, not caps run into the clock', () => {
    const html = render(false, false, { level: 'qualification', number: 4, state: 'loaded' });
    expect(html).toContain(`<span class="badge info connbar-state">${MATCH_STATE_LABELS.loaded}</span>`);
    expect(html).toMatch(/<span class="chip mono" title="Field 1: Qualification 4">Q4<\/span>/);
    expect(html).not.toContain('LOADED');
    expect(html).not.toContain('connbar-period');
    const group = divAt(html, html.indexOf('<div class="connbar-group">'));
    expect(group).toContain('connbar-state');
    expect(group).not.toContain('connbar-time');
  });

  it('tones the state badge by state, with the word always there', () => {
    expect(render(false, false, { level: 'qualification', number: 4, state: 'running' })).toContain('<span class="badge info connbar-state">Running</span>');
    expect(render(false, false, { level: 'qualification', number: 4, state: 'aborted' })).toContain('<span class="badge err connbar-state">Stopped</span>');
    expect(render(false, false, { level: 'qualification', number: 4, state: 'scheduled' })).toContain('<span class="badge off connbar-state">Scheduled</span>');
  });

  it('names a practice match in full on the chip', () => {
    expect(render(false, false, { level: 'practice', number: 1, state: 'loaded' })).toMatch(/<span class="chip mono"[^>]*>Practice 1<\/span>/);
  });

  it('puts the time of day in its own labeled slot after a rule, at the end of the fitted part', () => {
    const html = render(false, false, { level: 'qualification', number: 4, state: 'loaded' });
    expect(html).toMatch(/<div class="connbar-group connbar-time" title="Event time \(UTC\)"><span class="sep" aria-hidden="true"><\/span><span class="connbar-time-label">Time<\/span><span class="connbar-clock connbar-clock-wall">4:15[\s\u202f]PM<\/span><\/div>/);
    const fit = divAt(html, html.indexOf('<div class="connbar-fit"'));
    expect(fit.indexOf('connbar-time')).toBeGreaterThan(fit.indexOf('connbar-state'));
    const css = readFileSync(join(__dirname, '..', 'src', 'styles', 'app.css'), 'utf8');
    expect(cssRule(css, '.connbar-time')).toMatch(/margin-left:\s*auto/);
    expect(cssRule(css, '.connbar-time-label')).toMatch(/font-size:\s*var\(--t-small\)/);
    expect(css).not.toContain('.connbar-period {');
  });

  it('says EVENT IS HELD while it is held, and Stop All stays as it is', () => {
    const desk = stubDesk(true);
    const s = stubState(false);
    s.hold = { heldBy: 'headReferee', reason: null, at: '2026-01-01T16:10:00Z' };
    const html = renderToString(<EventBar state={s} desk={desk} now={new Date('2026-01-01T16:15:00Z')} theme="dark" onTheme={() => {}} onEmergency={() => {}} />);
    expect(html).toContain('Event is held');
    expect(html).toMatch(/<button type="button" class="btn stop connbar-stop-all">/);
  });

  it('has no em or en dash in its copy', () => {
    expect(readFileSync(join(__dirname, '..', 'src', 'shell', 'EventBar.tsx'), 'utf8')).not.toMatch(/[\u2013\u2014]/);
  });
});
