// The ready check, the field word in all-in-one mode, the wizard's admin code and ready check steps, and the
// Open here buttons, rendered without a browser.
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { blankEvent, initialState, type DeskInfo, type MatchRecord, type MatchState, type OpenArenaState } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { joinTargets } from '../src/lib/joinTargets.js';
import { JoinPage } from '../src/pages/Join.js';
import { ReadinessList } from '../src/shell/Readiness.js';
import { OverviewPage } from '../src/pages/Overview.js';
import { RolesPage } from '../src/pages/Roles.js';
import { fieldStatus } from '../src/shell/status.js';
import { AdminCodeStep, ReadyStep } from '../src/wizard/Wizard.js';

(globalThis as { window?: unknown }).window ??= {};

function stubDesk(over: Partial<DeskInfo> = {}): DeskInfo {
  const event = { ...blankEvent(), eventKey: 'fixture-scrim', name: 'Fixture scrimmage', shortName: 'Fixture', programId: 'ftc', timeZone: 'America/Los_Angeles', wizardCompletedAt: '2026-01-01T00:00:00Z' };
  return {
    version: '0.0.0-test',
    dataDir: 'data',
    event,
    teams: [{ number: '99901', displayName: 'Fixture Team 1', shortName: 'Fixture', pronunciation: '', city: '', region: '', pitLocation: '' }],
    programs: [{ programId: 'ftc', displayName: 'FTC', fieldSystems: [], teamNumberRule: 'digits', teamNumberPattern: '^\\d+$' }],
    packs: [],
    app: { port: 8720, bindings: [], experimental: { ftcRobotControlUnverified: false } },
    adminCode: { set: true, isDefault: false },
    roles: [
      { role: 'admin', label: 'Admin', sessions: 1 },
      { role: 'scorer', label: 'Scorer', sessions: 0 },
      { role: 'official', label: 'Official', sessions: 0 },
    ],
    session: { role: 'admin', expiresAt: '2026-01-02T00:00:00Z' },
    sessions: [],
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
    health: { startedAt: '2026-01-01T00:00:00Z', lastSeq: 10, logOk: true, loopLagMs: 1, maxLoopLagMs: 4, diskFreeBytes: 50 * 1024 ** 3, diskTotalBytes: 100 * 1024 ** 3, screensConnected: 0, lastBackupAt: null, restarts: 0 },
    wizard: { needed: false, missing: [] },
    screens: [],
    ...over,
  } as DeskInfo;
}

const FRC = (): DeskInfo =>
  stubDesk({
    event: { ...stubDesk().event!, programId: 'frc' },
    programs: [{ programId: 'frc', displayName: 'FRC', fieldSystems: [], teamNumberRule: 'digits', teamNumberPattern: '^\\d+$', robotControl: { offered: false, notOffered: null } }] as unknown as DeskInfo['programs'],
  });

function render(node: JSX.Element, desk: DeskInfo): string {
  const ctx: DeskContextValue = { desk, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };
  return renderToString(<DeskContext.Provider value={ctx}>{node}</DeskContext.Provider>);
}

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');

function record(key: string, number: number, state: MatchState, fieldId = '1', scheduledStart = '2027-02-06T09:00:00.000-08:00'): MatchRecord {
  return { match: { matchKey: key, level: 'qualification', number, fieldId, scheduledStart, sides: [] }, state, isReplay: false, period: null, startedAt: null };
}

function allInOne(records: MatchRecord[] = [], onField: Record<string, string | null> = {}, fields = [{ fieldId: '1', label: 'Field 1' }]): OpenArenaState {
  const s = initialState();
  s.mode = { fieldMode: 'allInOne', fieldSystem: null, official: false, changedAt: null };
  s.event.settings = { ...blankEvent(), fields, timeZone: 'America/Los_Angeles' };
  for (const r of records) s.matches.byKey[r.match.matchKey] = r;
  s.matches.order = records.map((r) => r.match.matchKey);
  s.matches.onField = onField;
  if (records.length > 0) s.schedule.publishedLevels = ['qualification'];
  return s;
}

describe('fieldStatus', () => {
  const desk = stubDesk();
  it('says so with no match on the field, and never that all is well', () => {
    expect(fieldStatus(allInOne(), desk)).toEqual({ tone: 'info', icon: 'dot', text: 'Field: no match loaded' });
  });

  it('names the match on the field and what it is doing', () => {
    expect(fieldStatus(allInOne([record('qm4', 4, 'running')], { '1': 'qm4' }), desk)).toMatchObject({ tone: 'info', icon: 'dot', text: 'Field: Q4 running' });
    expect(fieldStatus(allInOne([record('qm4', 4, 'loaded')], { '1': 'qm4' }), desk).text).toBe('Field: Q4 loaded');
    // A fun match the desk ended without a score stays in scoring, and nobody scores it.
    expect(fieldStatus(allInOne([{ ...record('qm4', 4, 'scoring'), endedAt: '2027-02-06T17:05:00.000Z' }], { '1': 'qm4' }), desk)).toMatchObject({ tone: 'info', text: 'Field: Q4 ended' });
    expect(fieldStatus(allInOne([record('qm4', 4, 'aborted')], { '1': 'qm4' }), desk)).toMatchObject({ tone: 'err', icon: 'x', text: 'Field: Q4 stopped' });
  });

  it('starts with the field label when the event has two fields', () => {
    const two = [
      { fieldId: '1', label: 'Field 1' },
      { fieldId: '2', label: 'North field' },
    ];
    expect(fieldStatus(allInOne([record('qm4', 4, 'running', '2')], { '2': 'qm4' }, two), desk).text).toBe('North field: Q4 running');
  });

  it('says not set up before a mode, and keeps linked mode as it was', () => {
    const none = initialState();
    expect(fieldStatus(none, stubDesk({ event: null })).text).toBe('Field: not set up');
    const linked = initialState();
    linked.mode = { fieldMode: 'linked', fieldSystem: 'fixture', official: false, changedAt: null };
    expect(fieldStatus(linked, desk)).toMatchObject({ tone: 'ok', text: 'Field: connected' });
  });

  it('never says Field: off in all-in-one mode', () => {
    for (const st of ['scheduled', 'loaded', 'running', 'scoring', 'underReview', 'committed', 'posted', 'aborted', 'replayPending'] as MatchState[]) {
      const w = fieldStatus(allInOne([record('qm4', 4, st)], { '1': 'qm4' }), desk);
      expect(w.text).not.toBe('Field: off');
      expect(w.text).not.toMatch(/[\u2014\u2013]/);
    }
    expect(fieldStatus(allInOne(), desk).text).not.toBe('Field: off');
  });
});

describe('Overview', () => {
  it('leads with the ready check and the Now card, and opens screens here', () => {
    const html = render(<OverviewPage state={allInOne()} />, stubDesk());
    const t = text(html);
    expect(t).toContain('Ready check');
    expect(t).toContain('Now');
    expect(t).not.toContain('Event key');
    expect(html).not.toContain('<dt>Log</dt>');
    expect(t).toContain('Open audience display');
    expect(t).toContain('Open head referee panel');
    expect(t).toContain('This list never blocks a start, Stop All, or Emergency.');
    expect(t).toContain('Robot control');
    expect(t).toContain('No match is loaded yet.');
    expect(t).toContain('No schedule published yet.');
    expect(html).not.toMatch(/[\u2014\u2013]/);
  });

  it('opens the display and the timer of each field when the event has two', () => {
    const fields = [{ fieldId: '1', label: 'Field 1' }, { fieldId: '2', label: 'North field' }];
    const t = text(render(<OverviewPage state={allInOne([], {}, fields)} />, stubDesk()));
    for (const w of ['Open field timer, Field 1', 'Open field timer, North field', 'Open audience display, North field']) expect(t).toContain(w);
    expect(text(render(<OverviewPage state={allInOne()} />, stubDesk()))).not.toContain('Open field timer,');
  });

  it('has no robot control row for FRC', () => {
    const t = text(render(<OverviewPage state={allInOne()} />, FRC()));
    expect(t).not.toContain('Robot control');
    expect(t.toLowerCase()).not.toContain('robot');
  });

  it('says the next match is behind', () => {
    const tenAgo = new Date(Date.now() - 10 * 60_000).toISOString();
    const t = text(render(<OverviewPage state={allInOne([record('qm1', 1, 'scheduled', '1', tenAgo)])} />, stubDesk()));
    expect(t).toMatch(/Q1 at .*, 10 min behind/);
    expect(t).toContain('0 of 1 played');
  });

  it('gives the day of a next match on a later day, and does not call it on time', () => {
    const later = new Date(Date.now() + 3 * 24 * 3600_000);
    const day = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'America/Los_Angeles' }).format(later);
    const t = text(render(<OverviewPage state={allInOne([record('qm1', 1, 'scheduled', '1', later.toISOString())])} />, stubDesk()));
    expect(t).toContain(`Q1 at ${day}, `);
    expect(t.toLowerCase()).not.toContain('on time');
  });
});

describe('wizard steps', () => {
  it('the admin code step starts at 2027 in plain sight, and keeps a code that is set', () => {
    const fresh = render(<AdminCodeStep onDone={() => {}} />, stubDesk({ adminCode: { set: false, isDefault: false } }));
    expect(fresh).toMatch(/<input id="admin-code"[^>]*type="text"[^>]*value="2027"/);
    expect(text(fresh)).toContain('Set the admin code');
    const set = render(<AdminCodeStep onDone={() => {}} />, stubDesk());
    expect(text(set)).toContain('The admin code is already set on this computer.');
    expect(text(set)).toContain('Keep it and continue');
    expect(text(set)).toContain('Change the code');
    expect(set).not.toContain('id="admin-code"');
    // The default code note points to the button beside it, not to a page.
    const isDefault = text(render(<AdminCodeStep onDone={() => {}} />, stubDesk({ adminCode: { set: true, isDefault: true } })));
    expect(isDefault).toContain('The admin code is still the default, 2027. Change it here');
    expect(isDefault).not.toContain('Roles and access page');
    const roles = text(render(<RolesPage {...({} as Parameters<typeof RolesPage>[0])} />, stubDesk({ adminCode: { set: true, isDefault: true } })));
    expect(roles).toContain('The admin code is still the default, 2027. Change it here');
    expect(roles).not.toContain('Roles and access page');
    // Signed out: the step asks for the code before setup goes on.
    expect(text(render(<AdminCodeStep onDone={() => {}} />, stubDesk({ session: null }))).replace(/\s+/g, ' ')).toContain('Sign in with the admin code to set up this event');
  });

  it('Roles and access shows its times by the event clock', () => {
    const session = { ref: 'a', role: 'scorer', device: 'd', address: '10.0.0.5', startedAt: '2027-01-17T12:00:00.000Z', expiresAt: '2027-01-17T13:00:00.000Z' };
    const over = { sessions: [session], event: { timeZone: 'Asia/Kolkata' } } as unknown as Partial<DeskInfo>;
    const html = render(<RolesPage {...({} as Parameters<typeof RolesPage>[0])} />, stubDesk(over));
    expect(html).toMatch(/>5:30\sPM</);
    expect(html).toMatch(/>6:30\sPM</);
  });

  it('Roles and access and the ready check say how many wrong codes came in', () => {
    const roles = (wrongCodes: DeskInfo['wrongCodes']) => text(render(<RolesPage {...({} as Parameters<typeof RolesPage>[0])} />, stubDesk({ wrongCodes }))).replace(/\s+/g, ' ');
    expect(roles(null)).not.toContain('wrong code');
    expect(roles({ count: 3, addresses: 1 })).toContain('3 wrong codes in the last 10 minutes, from 1 address.');
    expect(roles({ count: 3, addresses: 1 })).not.toContain('Someone may be guessing');
    expect(roles({ count: 212, addresses: 3 })).toContain('212 wrong codes in the last 10 minutes, from 3 addresses. Someone may be guessing. Use a longer code.');
    const overview = (count: number) => text(render(<OverviewPage state={allInOne()} />, stubDesk({ wrongCodes: { count, addresses: 3 } })));
    expect(overview(29)).not.toContain('wrong codes');
    expect(overview(30)).toContain('30 wrong codes in the last 10 minutes');
  });

  it('the ready check step finishes setup with no Go to buttons', () => {
    const html = render(<ReadyStep onBack={() => {}} onFinish={() => {}} busy={false} />, stubDesk());
    const t = text(html);
    expect(t).toContain('Finish setup');
    expect(t).not.toContain('Go to');
    expect(t).toContain('Checked once OpenArena serves the network.');
    expect(html).not.toMatch(/[\u2014\u2013]/);
  });
});

describe('Join codes on this computer', () => {
  it('with no network, opens screens here with no QR code', () => {
    const t = render(<JoinPage state={allInOne()} />, stubDesk({ lan: { ...stubDesk().lan, endpoints: [] } }));
    expect(t).toContain('On this computer');
    expect(t).toContain('Open here');
    expect(t).toContain('Go to Displays');
    expect(t).not.toContain('class="qr"');
    expect(t).not.toMatch(/[\u2014\u2013]/);
  });

  it('with a network, every card but the certificate opens here', () => {
    const html = render(<JoinPage state={allInOne()} />, stubDesk());
    const cards = joinTargets('https://10.0.0.2:8720/', [], null, []).length;
    expect(html.match(/Open here/g)?.length).toBe(cards);
    const cert = html.slice(html.indexOf('Trust the certificate'), html.indexOf('</section>', html.indexOf('Trust the certificate')));
    expect(cert).not.toContain('Open here');
  });
});

it('a ready check row about the crew has its button (L12)', () => {
  expect(renderToString(<ReadinessList items={[{ id: 'scorers', label: 'Scorer tablets', page: 'crew', tone: 'warn', says: 'Not here.' }]} go={() => {}} />)).toContain('Go to Crew');
});
