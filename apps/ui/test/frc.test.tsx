// FRC events get no robot features: the Robot page, its menu item, the event bar's robot badge,
// and the Settings robot cards all read the program's robotControl from GET /api/desk. The stop
// slot stays, says "Stop match", and says it stops the clock, not robots. FTC is unchanged.
import { renderToString } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { blankEvent, initialState, type DeskInfo, type OpenArenaState } from '@openarena/domain';
import frcProfile from '@openarena/schemas/data/profiles/frc.json';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { linkDown } from '../src/lib/link.js';
import { SCORE_ORDER_NOTE, rankedByScoreOrder, robotControlOffered, robotNotOffered, robotUiShown, STOP_MATCH_SAYS, stopMatchWords } from '../src/lib/program.js';
import { PAGES } from '../src/pages/index.js';
import { PracticeDialog } from '../src/pages/allinone/Practice.js';
import { RobotGatedPage } from '../src/pages/RobotGate.js';
import { EventBar } from '../src/shell/EventBar.js';
import { DialogStopAll } from '../src/shell/FieldKeys.js';
import { pressStopAll } from '../src/shell/stopPress.js';
import { ToastHost } from '../src/shell/toast.js';

const FRC_TEXT = frcProfile.robotControl.notOffered;

const PROGRAMS = [
  { programId: 'ftc', displayName: 'FIRST Tech Challenge', fieldSystems: [], teamNumberRule: '', teamNumberPattern: '', robotControl: { offered: true, notOffered: null } },
  { programId: 'frc', displayName: 'FIRST Robotics Competition', fieldSystems: [], teamNumberRule: '', teamNumberPattern: '', robotControl: { offered: false, notOffered: FRC_TEXT } },
  { programId: 'tablePlay', displayName: 'Table play', fieldSystems: [], teamNumberRule: '', teamNumberPattern: '', robotControl: { offered: false, notOffered: null } },
];

const PACKS = [
  { packId: 'demo-fictional-ftc', programId: 'ftc', gameName: 'Demo', seasonLabel: 'Demo', fictional: true, rankedBy: 'rankingPoints' },
  { packId: 'frc-2026-rebuilt', programId: 'frc', gameName: 'REBUILT', seasonLabel: '2026', fictional: false, rankedBy: 'rankingPoints' },
  { packId: 'frc-2026-alliance-score', programId: 'frc', gameName: 'Alliance score only, REBUILT timing', seasonLabel: '2026', fictional: false, rankedBy: 'scoreOrder' },
];

function stubDesk(programId: string | null, opts: { packId?: string; experimental?: boolean; programs?: unknown[] } = {}): DeskInfo {
  const event = programId ? { ...blankEvent(), eventKey: 'shop-test', name: 'Shop test', shortName: 'Shop', programId, seasonPackId: opts.packId ?? '' } : null;
  return {
    version: '0.0.0-test',
    event,
    teams: [],
    programs: opts.programs ?? PROGRAMS,
    packs: PACKS,
    app: { port: 8720, bindings: [], experimental: { ftcRobotControlUnverified: opts.experimental ?? false } },
    sources: [],
    session: { role: 'admin', expiresAt: '2027-01-01T00:00:00Z' },
  } as unknown as DeskInfo;
}

function stubState(robot: 'off' | 'test' = 'off'): OpenArenaState {
  const s = initialState();
  s.mode = { fieldMode: 'allInOne', fieldSystem: null, official: false, changedAt: null };
  if (robot !== 'off') s.robot.setting = { value: robot, transport: 'sim', acknowledgedUnverified: true, changedAt: '2027-01-01T00:00:00Z' } as never;
  return s;
}

function withDesk(desk: DeskInfo, node: JSX.Element): string {
  const value: DeskContextValue = { desk, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };
  return renderToString(<DeskContext.Provider value={value}>{node}</DeskContext.Provider>);
}

function page(id: string, desk: DeskInfo, state: OpenArenaState): string {
  const Page = PAGES.find((p) => p.id === id)!.component;
  return withDesk(desk, <Page state={state} />);
}

function eventBar(desk: DeskInfo, state: OpenArenaState): string {
  return withDesk(desk, <EventBar state={state} desk={desk} now={new Date('2027-01-01T16:15:00Z')} theme="dark" onTheme={() => {}} onEmergency={() => {}} />);
}

/** Visible text, without tags or React's text separators. */
const text = (html: string) => html.replace(/<!-- -->/g, '').replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

describe('FRC: no robot control', () => {
  beforeAll(() => {
    const error = console.error.bind(console);
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      if (typeof args[0] === 'string' && args[0].includes('useLayoutEffect does nothing on the server')) return;
      error(...args);
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reads the event program from the programs list, which is an array', () => {
    expect(robotControlOffered(stubDesk('frc'))).toBe(false);
    expect(robotControlOffered(stubDesk('tablePlay'))).toBe(false);
    expect(robotControlOffered(stubDesk('ftc'))).toBe(true);
    // No event yet (the Events home, the wizard): nothing to hide.
    expect(robotControlOffered(stubDesk(null))).toBe(true);
    // An older core with no robotControl field: offered, so FTC is unchanged.
    expect(robotControlOffered(stubDesk('ftc', { programs: [{ programId: 'ftc', displayName: 'FTC', fieldSystems: [], teamNumberRule: '', teamNumberPattern: '' }] }))).toBe(true);
    expect(robotControlOffered(stubDesk('ftc', { programs: [] }))).toBe(true);
    // A list that holds programs but not this event's: not offered (never fail open on a failed lookup).
    expect(robotControlOffered(stubDesk('frc', { programs: [PROGRAMS[0]] }))).toBe(false);
  });

  it('keeps the robot pages for a live robot setting, so a live link is never hidden', () => {
    expect(robotUiShown(stubDesk('frc'), stubState('off'))).toBe(false);
    expect(robotUiShown(stubDesk('frc'), stubState('test'))).toBe(true);
    expect(robotUiShown(stubDesk('ftc'), stubState('off'))).toBe(true);
  });

  it("gives the profile's not-offered text, or the plain line for a program with none", () => {
    expect(robotNotOffered(stubDesk('frc'))).toEqual(FRC_TEXT);
    expect(robotNotOffered(stubDesk('frc')).title).toBe('FRC robot control is not offered');
    expect(robotNotOffered(stubDesk('tablePlay')).title).toBe('Robot control is not offered for this program');
  });

  it('the Robot page on an FRC event shows the not-offered text, no Stop All, and never polls /api/robot', () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('no fetch in this test')));
    vi.stubGlobal('fetch', fetchSpy);
    const html = withDesk(stubDesk('frc'), <RobotGatedPage state={stubState()} />);
    const t = text(html);
    expect(t).toContain('Robot control');
    expect(t).toContain('Not offered for this program.');
    expect(t).toContain('FRC robot control is not offered');
    for (const line of FRC_TEXT.body) expect(t).toContain(line);
    expect(t).not.toContain('Stop All');
    expect(t).not.toContain('Team STOP');
    expect(fetchSpy).not.toHaveBeenCalled();
    // The registry uses the gate.
    expect(page('robot', stubDesk('frc'), stubState())).toContain('FRC robot control is not offered');
  });

  it('the Robot page on an FTC event is the existing page, Stop All and all', () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('no fetch in this test'))));
    const t = text(page('robot', stubDesk('ftc'), stubState()));
    expect(t).toContain('Stop All');
    expect(t).not.toContain('Not offered for this program.');
  });

  it('hides the Robot control menu item on an FRC event only', () => {
    const robot = PAGES.find((p) => p.id === 'robot')!;
    expect(robot.shown?.(stubDesk('frc'), stubState())).toBe(false);
    expect(robot.shown?.(stubDesk('frc'), stubState('test'))).toBe(true);
    expect(robot.shown?.(stubDesk('ftc'), stubState())).toBe(true);
    // Alliances and playoffs, Crew, and the day plan show only in all-in-one mode, whatever the program.
    expect(PAGES.filter((p) => !['robot', 'playoffs', 'crew', 'day'].includes(p.id)).every((p) => p.shown === undefined)).toBe(true);
  });

  it('the event bar on an FRC event: no robot badge even with the switch on, and the stop slot reads Stop match', () => {
    const html = eventBar(stubDesk('frc', { experimental: true }), stubState());
    const t = text(html);
    expect(t).not.toContain('Robot control switch');
    expect(t).not.toContain('Stop All');
    expect(t).toContain('Stop match');
    expect(t).toContain(STOP_MATCH_SAYS);
    expect(STOP_MATCH_SAYS).toBe('Stops the match clock and plays the stop sound. It does not stop robots: drive teams disable their own robots at their Driver Stations.');
    // The same slot, the same place, the same press with no confirm.
    expect(html).toContain('data-slot="stop-all"');
    expect(html).toMatch(/<button[^>]*connbar-stop-all[^>]*aria-describedby="connbar-stop-says"/);
    expect(html.indexOf('Stop match')).toBeGreaterThan(html.indexOf('! Emergency'));
  });

  it('the event bar on an FTC event is unchanged: the badge and Stop All', () => {
    const t = text(eventBar(stubDesk('ftc', { experimental: true }), stubState()));
    expect(t).toContain('Robot control switch: experimental');
    expect(t).toContain('Stop All');
    expect(t).not.toContain('Stop match');
    // The Events home (no event open) keeps Stop All too.
    expect(text(eventBar(stubDesk(null), stubState()))).toContain('Stop All');
  });

  it('Settings on an FRC event: one Robot control card with the not-offered line, no experimental card', () => {
    const t = text(page('settings', stubDesk('frc', { experimental: true }), stubState()));
    expect(t).not.toContain('Experimental: FTC robot control');
    expect(t).not.toContain('Robot control for this event');
    expect(t).toContain('Robot control');
    expect(t).toContain(FRC_TEXT.body[0]!);
    const ftc = text(page('settings', stubDesk('ftc', { experimental: true }), stubState()));
    expect(ftc).toContain('Experimental: FTC robot control');
    expect(ftc).not.toContain(FRC_TEXT.body[0]!);
  });

  it('the stop slot and the dialogs say how many matches one press stops, and as for one when that is not known', () => {
    const run = (n: number) => {
      const s = stubState();
      for (let i = 1; i <= n; i += 1) {
        s.matches.byKey[`qm${i}`] = { match: { matchKey: `qm${i}`, level: 'qualification', number: i, fieldId: String(i), scheduledStart: '', sides: [] }, state: 'running' } as never;
        s.matches.onField[String(i)] = `qm${i}`;
      }
      return s;
    };
    const dialog = (programId: string, running: number | null) => {
      const value: DeskContextValue = { desk: stubDesk(programId), refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: true, running };
      return renderToString(<DeskContext.Provider value={value}><DialogStopAll /></DeskContext.Provider>);
    };
    const two = text(eventBar(stubDesk('frc'), run(2)));
    expect(two).toContain('Stop 2 matches');
    expect(two).toContain(stopMatchWords(2).says);
    expect(two).not.toContain('Stop match');
    expect(text(dialog('frc', 2))).toContain('Stop 2 matches');
    expect(dialog('frc', 2)).toContain(stopMatchWords(2).says);

    for (const n of [0, 1]) expect(text(eventBar(stubDesk('frc'), run(n)))).toContain('Stop match');
    for (const n of [null, 1]) expect(text(dialog('frc', n))).toContain('Stop match');
    // With no link the last count may be wrong.
    linkDown.set(true);
    try {
      const t = text(eventBar(stubDesk('frc'), run(2)));
      expect(t).toContain('Stop match');
      expect(t).toContain(STOP_MATCH_SAYS);
    } finally {
      linkDown.set(false);
    }

    // With robot control it stays Stop All.
    expect(text(eventBar(stubDesk('ftc'), run(2)))).toContain('Stop All');
    expect(text(dialog('ftc', 2))).toContain('Stop All');
  });

  it('says after the press how many matches the core stopped', async () => {
    for (const [aborted, says] of [[['qm1', 'qm2'], 'The clocks of 2 matches are stopped.'], [['qm1'], 'The match clock is stopped.']] as const) {
      vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ok: true, stops: [], aborted, overrides: [] })));
      pressStopAll((n) => stopMatchWords(n).done);
      await expect.poll(() => text(renderToString(<ToastHost />))).toContain(says);
    }
  });

  it('copy has no em or en dashes', () => {
    for (const s of [STOP_MATCH_SAYS, ...Object.values(stopMatchWords(2)), SCORE_ORDER_NOTE, robotNotOffered(stubDesk('tablePlay')).body[0]!]) expect(s).not.toMatch(/[\u2013\u2014]/);
  });
});

describe('FRC: rankings and practice', () => {
  it('notes plain score order on Results for the alliance score pack only', () => {
    expect(rankedByScoreOrder(stubDesk('frc', { packId: 'frc-2026-alliance-score' }))).toBe(true);
    expect(rankedByScoreOrder(stubDesk('frc', { packId: 'frc-2026-rebuilt' }))).toBe(false);
    expect(rankedByScoreOrder(stubDesk(null))).toBe(false);
    expect(text(page('results', stubDesk('frc', { packId: 'frc-2026-alliance-score' }), stubState()))).toContain(SCORE_ORDER_NOTE);
    expect(text(page('results', stubDesk('frc', { packId: 'frc-2026-rebuilt' }), stubState()))).not.toContain('Plain score order');
  });

  it('the practice picker takes 3 per side from the FRC profile', () => {
    const shape = { sides: frcProfile.shape.sides.map((s) => ({ id: s.id, label: s.label })), teamsPerSide: frcProfile.shape.teamsPerSide };
    expect(shape.teamsPerSide).toBe(3);
    const state = stubState();
    state.event = { settings: { ...blankEvent(), programId: 'frc', fields: [{ fieldId: '1', label: 'Field 1' }] } } as never;
    const t = text(renderToString(<PracticeDialog state={state} shape={shape} onClose={() => {}} />));
    expect(t).toContain('Red 3');
    expect(t).toContain('Blue 3');
    expect(t).not.toContain('Red 4');
    expect(t).toContain('Pick up to 6 teams. Every slot is optional: leave one open to run without that robot.');
  });
});
