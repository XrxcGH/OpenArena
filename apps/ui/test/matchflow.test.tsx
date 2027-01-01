import { readFileSync } from 'node:fs';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { initialState, type DeskInfo, type MatchRecord, type OpenArenaState } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { PAGES } from '../src/pages/index.js';
import { startWhy, stoppedLine } from '../src/pages/Matches.js';
import { OfficialSignIn } from '../src/pages/allinone/OfficialAccess.js';
import { ReplyLine } from '../src/pages/allinone/parts.js';
import { stopAll, stoppedMatchesLine } from '../src/pages/robotApi.js';

const SETTINGS = {
  eventKey: 'shop-scrimmage',
  name: 'Shop scrimmage',
  shortName: 'Shop scrim',
  startDate: '2027-02-06',
  endDate: '2027-02-06',
  timeZone: 'America/Los_Angeles',
  programId: 'ftc',
  seasonPackId: 'demo-fictional-ftc',
  eventTier: 'standard',
  fieldSystemMode: 'allInOne',
  official: false,
  hostKind: 'groundworkInHouse',
  hostName: 'Groundwork Robotics',
  fields: [{ fieldId: '1', label: 'Field 1' }],
  scorerStations: [],
  tables: [],
} as unknown as NonNullable<OpenArenaState['event']['settings']>;

function record(state: MatchRecord['state'], key = 'qm1', number = 1): MatchRecord {
  return {
    match: { matchKey: key, level: 'qualification', number, fieldId: '1', scheduledStart: '', sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99902'] }] },
    state,
    isReplay: false,
    period: null,
    startedAt: state === 'aborted' ? '2027-02-06T09:00:00.000-08:00' : null,
  };
}

function eventState(onField: MatchRecord, hostKind = 'groundworkInHouse'): OpenArenaState {
  const s = initialState();
  s.mode = { fieldMode: 'allInOne', fieldSystem: null, official: false, changedAt: null };
  s.event = { settings: { ...SETTINGS, hostKind } as typeof SETTINGS };
  const qm2 = record('scheduled', 'qm2', 2);
  s.matches = { byKey: { [onField.match.matchKey]: onField, qm2 }, order: [onField.match.matchKey, 'qm2'], onField: { '1': onField.match.matchKey } };
  return s;
}

const DESK = { session: { role: 'desk', roles: ['desk'], expiresAt: '2027-02-06T23:59:00.000-08:00' }, roles: [{ role: 'official', label: 'Official', sessions: 0 }] } as unknown as DeskInfo;

function provide(node: React.ReactNode, desk: DeskInfo = DESK): string {
  const value: DeskContextValue = { desk, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };
  return renderToString(<DeskContext.Provider value={value}>{node}</DeskContext.Provider>);
}

function matches(state: OpenArenaState, desk: DeskInfo = DESK): string {
  const Page = PAGES.find((p) => p.id === 'matches')!.component;
  return provide(<Page state={state} />, desk);
}

describe('the match console after a stop', () => {
  it('an aborted match shows three Official buttons, Unload among them, and says an Official decides', () => {
    const html = matches(eventState(record('aborted')));
    expect(html).toContain('Unload (Official)');
    expect(html).toContain('Set for replay (Official)');
    expect(html).toContain('Score what was played (Official)');
    expect(html).toContain('Decide what happens next');
    expect(html).toContain('This match was stopped.');
  });

  it('a match stopped before it started is not offered for scoring', () => {
    const html = matches(eventState({ ...record('aborted'), startedAt: null }));
    expect(html).toContain('Set for replay (Official)');
    expect(html).toContain('set it for a replay, or unload it.');
    expect(html).not.toMatch(/score what was played/i);
  });

  it('at a team-hosted practice the desk decides, with no Official sign-in', () => {
    const html = matches(eventState(record('aborted'), 'teamHostedPractice'));
    expect(html).toContain('>Unload<');
    expect(html).not.toContain('(Official)');
    expect(html).toContain('The desk decides');
  });

  it('a desk computer signed in as Official sees plain buttons and the Official status', () => {
    const official = { ...DESK, session: { role: 'desk', roles: ['desk', 'official'], expiresAt: '2027-02-06T23:59:00.000-08:00' } } as unknown as DeskInfo;
    const html = matches(eventState(record('aborted')), official);
    expect(html).not.toContain('(Official)');
    expect(html).toContain('Sign out Official');
    expect(html).toContain('Signed in as Official on this computer');
  });

  it('a match set for a replay never leaves the console empty: the picker offers it', () => {
    const html = matches(eventState(record('replayPending')));
    expect(html).toContain('Match to load');
    expect(html).toContain('(replay)');
    expect(html).toContain('>Load<');
  });

  it('a loaded match shows Start and Unload with the name of the match, and the ready clock', () => {
    const html = matches(eventState(record('loaded')));
    expect(html).toContain('Start Q1');
    expect(html).toContain('Unload Q1');
  });

  it('an emergency banner turns every start off and says to clear it first', () => {
    const start = /<button[^>]*disabled=""[^>]*>(<svg.*?<\/svg>)?Start (match|Q1)<\/button>/;
    const s = eventState(record('loaded'));
    s.alerts.emergency = { kind: 'hold', text: 'Hold', raisedAt: '' } as never;
    const html = matches(s);
    expect(html).toMatch(start);
    expect(html).toContain('The emergency banner is up, so no match can start. Clear the banner when it is safe, then start the match.');
    const practice = record('loaded', 'pm1');
    practice.match.level = 'practice';
    const p = eventState(practice);
    expect(matches(p)).not.toMatch(start);
    p.alerts.emergency = s.alerts.emergency;
    expect(matches(p)).toMatch(start);
    expect(matches(p)).toContain('so no match can start');
  });
});

describe('the screens card at an event with two fields', () => {
  it('a display opened without a field follows the first match on any field', () => {
    const s = eventState(record('scheduled'));
    s.event.settings!.fields = [{ fieldId: '1', label: 'Field 1' }, { fieldId: '2', label: 'Field 2' }] as never;
    const running = { ...record('running', 'qm2', 2), startedAt: new Date().toISOString() };
    running.match.fieldId = '2';
    s.matches = { byKey: { qm1: record('scheduled'), qm2: running }, order: ['qm1', 'qm2'], onField: { '1': null, '2': 'qm2' } };
    const screen = (field: string | null) => ({ id: String(field), kind: 'display', station: null, field, view: null, label: 'Screen' });
    const html = matches(s, { ...DESK, screens: [screen(null), screen('1')] } as unknown as DeskInfo);
    // The display with no field shows the match that runs on field 2; the one opened for field 1 does not.
    expect(html).toContain('Q2, live score');
    expect(html).toContain('Up next Q1');
  });
});

describe('the field card', () => {
  it('a running match offers End early with a confirm, and the Abort note', () => {
    const html = matches(eventState({ ...record('running'), startedAt: new Date().toISOString() }));
    expect(html).toContain('End early…');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).not.toContain('Abort (Official)');
    expect(html).toContain('End early asks you to confirm, then scores what was played.');
    expect(html).not.toContain('Abort asks');
    expect(html).toContain('Field 1 · Qualification 1');
    expect(html).toContain('Running');
  });

  it('a committed match says so, offers Post and Correct score, and holds the next load until the post', () => {
    const s = eventState(record('committed'));
    s.scoring.results.qm1 = {
      matchKey: 'qm1',
      eventId: 'x',
      official: true,
      source: 'openarena',
      sides: [
        { id: 'red', teams: ['99901'], score: 87, disqualified: [], surrogates: [], rankingPoints: {}, aggregates: {} },
        { id: 'blue', teams: ['99902'], score: 64, disqualified: [], surrogates: [], rankingPoints: {}, aggregates: {} },
      ],
      result: { winner: 'red', tie: false },
      breakdown: { sides: {}, field: {} },
      committedAt: '2027-02-06T10:42:30.000-08:00',
    } as never;
    s.scoring.committedBy = { qm1: 'official' };
    const html = matches(s);
    for (const text of ['Committed, not posted', 'Red wins by 23', 'Committed by the head referee at', 'Post and load Q2', '>Post<', '>Correct score<', 'Load Q2', 'Loads after you post Qualification 1.']) expect(html).toContain(text);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Load Q2<\/button>/);
    s.scoring.committedBy = { qm1: 'desk' };
    expect(matches(s)).toContain('Committed by the desk at');
    expect(matches(s)).not.toContain('head referee committed');
    expect(matches(s)).toContain('The score is committed. Screens show it only when you post.');
  });

  it('sends a committed match with no saved score back to the head referee panel, with no Post', () => {
    const html = matches(eventState(record('committed')));
    expect(html).toContain('The commit did not finish, so no score is saved.');
    expect(html).toContain('Check that the disk is not full, then commit the match again on the head referee panel.');
    expect(html).toContain('Open the head referee panel');
    expect(html).not.toContain('Post to screens');
  });

  it('shows the projector, the screens, and up next beside the field card', () => {
    const html = matches(eventState(record('loaded')));
    expect(html).toContain('On the projector');
    expect(html).toContain('src="/s/display/?field=1&amp;preview=1"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('No screens are connected.');
    expect(html).toContain('Up next');
  });
});

describe('start reasons and stop lines', () => {
  it('names the tablets a start waits for', () => {
    expect(startWhy({ missing: [{ stationId: 'red', label: 'Red scorer' }, { stationId: 'field', label: 'Field scorer' }], blockers: [] })).toEqual(['Start waits for these tablets to sign in: Red scorer, Field scorer.']);
    expect(startWhy({ missing: [], blockers: [] })).toEqual([]);
    expect(startWhy(null)).toEqual([]);
  });

  it('says how a match was stopped', () => {
    expect(stoppedLine({ cause: 'stopAll', by: 'desk', at: '2027-02-06T09:01:00.000-08:00', officialOverride: true })).toMatch(/^Stopped by Stop All at .+\. Stop All never waits for a code, so it is logged as an Official override\.$/);
    expect(stoppedLine({ cause: 'abort', by: 'official', at: '2027-02-06T09:01:00.000-08:00', officialOverride: false })).toMatch(/^Stopped by an abort at /);
    expect(stoppedLine({ cause: 'stopAll', by: 'desk', at: '2027-02-06T17:01:00.000Z', officialOverride: false }, 'Stop All', 'America/New_York')).toMatch(/at 12:01:00\sPM\./);
    expect(stoppedLine({ cause: 'stopAll', by: 'desk', at: '2027-02-06T17:01:00.000Z', officialOverride: false }, 'Stop All', 'Asia/Tokyo')).toMatch(/at 2:01:00\sAM\./);
    expect(stoppedLine(null)).toBe('This match was stopped.');
    // The button's own name at an event with no robot control.
    expect(stoppedLine({ cause: 'stopAll', by: 'desk', at: '2027-02-06T09:01:00.000-08:00', officialOverride: true }, 'Stop match')).toMatch(/^Stopped by Stop match at .+\. Stop match never waits for a code, so it is logged as an Official override\.$/);
  });

  it('the Stop All toast names the stopped matches, and the Official only when it overrode one', () => {
    expect(stoppedMatchesLine([], [])).toBe('');
    expect(stoppedMatchesLine(['qm4'], ['qm4'])).toBe('Qualification 4 is stopped. The head referee decides what happens next: replay it, score what was played, or unload it.');
    expect(stoppedMatchesLine(['pm2'], [])).toBe('Practice 2 is stopped.');
  });

  it('on the Events home, says what Stop All does to the match of the event that waits, and shows an error when it is not saved', async () => {
    const answer = (body: object) => vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ok: true, stops: [], aborted: [], overrides: [], ...body })));
    try {
      answer({ waits: { saved: true, says: 'It stops Practice 1 in Shop A as soon as that event opens again.' } });
      expect(await stopAll()).toEqual({ refused: [], says: 'It stops Practice 1 in Shop A as soon as that event opens again.' });
      answer({ saved: false, waits: { saved: false, says: 'This Stop All is not saved.' } });
      expect(await stopAll()).toEqual({ refused: ['This Stop All is not saved.'], says: '' });
      // OpenArena drives one robot at most, so the drivers of the others are always told.
      answer({ stops: [{ queued: true, says: 'STOP sent.' }] });
      expect((await stopAll()).says).toBe('Stop All sent. Watch each tile for STOP received and OpMode ended. Tell every drive team to stop its robot now.');
      answer({});
      expect((await stopAll()).says).toBe('No match is running now. OpenArena does not control the robots. Tell every drive team to stop its robot now.');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('the Official sign-in in place', () => {
  it('asks for the admin code with a labelled password field', () => {
    const html = provide(<OfficialSignIn verb="unload" onSignedIn={() => {}} />);
    expect(html).toContain('Admin code');
    expect(html).toContain('type="password"');
    expect(html).toContain('Sign in and unload');
    expect(html).toContain('Role: Official');
  });

  it('a refusal that needs the Official shows the sign-in, and no reply says Done.', () => {
    const html = provide(<ReplyLine reply={{ ok: false, status: 403, says: 'An abort needs an Official.', signIn: 'official' }} onRetry={() => {}} />);
    expect(html).toContain('Sign in and try again');
    expect(html).not.toContain('Sign in on the Roles and access page');
    const unauth = provide(<ReplyLine reply={{ ok: false, status: 401, says: 'Sign in first.' }} />);
    expect(unauth).not.toContain('Sign in on the Roles and access page');
    expect(provide(<ReplyLine reply={{ ok: true, status: 200 }} />)).not.toContain('Done.');
  });
});

describe('copy and stop safety', () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const files = ['../src/pages/Matches.tsx', '../src/pages/allinone/OfficialAccess.tsx', '../src/pages/allinone/parts.tsx'];

  it('has no em or en dashes', () => {
    for (const f of files) expect(read(f), f).not.toMatch(/[\u2013\u2014]/);
  });

  it('never puts a Stop, Disable, or Emergency control behind the Official sign-in', () => {
    for (const f of [...files, '../src/pages/allinone/Practice.tsx', '../src/shell/EventBar.tsx', '../src/App.tsx']) {
      const src = read(f);
      for (const m of src.matchAll(/<OfficialButton[\s\S]*?\/>/g)) expect(m[0], f).not.toMatch(/label="[^"]*(Stop|Disable|Emergency)/i);
    }
  });
});
