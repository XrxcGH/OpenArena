// The Events home, its dialogs, and the File menu items, rendered without a browser.
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { blankEvent, initialState, type BackupCompare, type DeskInfo, type EventDeleteDetails, type EventLibraryInfo, type EventSummary, type OpenArenaState } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { confirmNotes, ConfirmSwitch, deletedSays, DeleteEvent, deleteNotes, DeleteSummary, UnconfirmedStop, BeforeRestart, waitsForPerson } from '../src/events/EventDialogs.js';
import { cannotOpen, DeleteButton, EventsHome, EventTable, rowBadges } from '../src/events/EventsHome.js';
import { SimulateDialog } from '../src/events/SimulateDialog.js';
import { deleteEvent, restartForSwitch, restartFromBrowser } from '../src/events/eventsApi.js';
import { eventMenuItems } from '../src/events/menu.js';
import { dateRange } from '../src/lib/labels.js';
import { Wizard } from '../src/wizard/Wizard.js';

(globalThis as { window?: unknown }).window ??= {};

const DASH = /[\u2013\u2014]/;

function library(over: Partial<EventLibraryInfo> = {}): EventLibraryInfo {
  return {
    enabled: true,
    pinnedSays: null,
    home: false,
    root: 'C:/Users/fixture/Documents/OpenArena/events',
    currentId: 'shop-b',
    recent: [
      { id: 'shop-b', name: 'Shop practice B', eventKey: 'shop-practice-b', startDate: '2027-01-16', endDate: '2027-01-17' },
      { id: 'shop-a', name: 'Shop practice A', eventKey: 'shop-practice-a', startDate: '2027-01-31', endDate: '2027-02-01' },
    ],
    restartPending: false,
    firstEvent: false,
    ...over,
  };
}

function stubDesk(over: Partial<DeskInfo> = {}): DeskInfo {
  return {
    version: '0.0.0-test',
    dataDir: 'data',
    event: { ...blankEvent(), eventKey: 'shop-practice-b', name: 'Shop practice B', shortName: 'Practice B', programId: 'ftc', wizardCompletedAt: '2026-12-20T00:00:00Z' },
    teams: [],
    programs: [{ programId: 'ftc', displayName: 'FTC', fieldSystems: [], teamNumberRule: 'digits', teamNumberPattern: '^\\d+$' }],
    packs: [],
    app: { port: 8720, bindings: [], experimental: { ftcRobotControlUnverified: false } },
    adminCode: { set: true, isDefault: false },
    roles: [{ role: 'admin', label: 'Admin', sessions: 1 }],
    session: { role: 'admin', expiresAt: '2026-12-21T00:00:00Z' },
    sessions: [],
    lan: { port: 8720, loopbackUrl: 'http://127.0.0.1:8720/', endpoints: [], interfaces: [], tls: { serverFingerprint: null, caFingerprint: null, createdAt: null, expiresAt: null }, restartNeeded: false, restartReasons: [] },
    sources: [],
    health: { startedAt: '2026-12-20T00:00:00Z', lastSeq: 1, logOk: true, loopLagMs: 1, maxLoopLagMs: 1, diskFreeBytes: null, diskTotalBytes: null, screensConnected: 0, lastBackupAt: null, restarts: 0 },
    wizard: { needed: false, missing: [] },
    library: library(),
    ...over,
  } as DeskInfo;
}

const ctx = (desk: DeskInfo): DeskContextValue => ({ desk, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false });
const render = (desk: DeskInfo, node: JSX.Element) => renderToString(<DeskContext.Provider value={ctx(desk)}>{node}</DeskContext.Provider>);
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');

function summary(over: Partial<EventSummary>): EventSummary {
  return {
    id: 'shop-a',
    name: 'Shop practice A',
    shortName: 'Practice A',
    eventKey: 'shop-practice-a',
    programId: 'ftc',
    startDate: '2027-01-16',
    endDate: '2027-01-17',
    fieldSystemMode: 'allInOne',
    official: false,
    status: 'ready',
    keyClash: false,
    lastOpenedAt: null,
    lastChangedAt: null,
    current: false,
    archived: false,
    path: 'events/shop-a',
    ...over,
  };
}

function stateWith(robot: 'off' | 'test', matches: Record<string, 'running' | 'loaded'>, emergency = false): OpenArenaState {
  const s = initialState();
  s.robot = { ...s.robot, setting: { ...s.robot.setting, value: robot } } as never;
  s.matches = { ...s.matches, byKey: Object.fromEntries(Object.entries(matches).map(([k, st]) => [k, { match: { matchKey: k, level: 'practice', number: Number(k.slice(2)) }, state: st }])) } as never;
  if (emergency) s.alerts = { ...s.alerts, emergency: { kind: 'hold', message: 'Hold.', raisedAt: '2026-12-20T00:00:00Z', raisedBy: 'desk' } } as never;
  return s;
}

describe('dateRange', () => {
  it('says the dates in words, with "to" and never a dash', () => {
    expect(dateRange('2027-01-16', '2027-01-16')).toBe('Jan 16, 2027');
    expect(dateRange('2027-01-16', '2027-01-17')).toBe('Jan 16 to 17, 2027');
    expect(dateRange('2027-01-31', '2027-02-01')).toBe('Jan 31 to Feb 1, 2027');
    expect(dateRange('2026-12-31', '2027-01-01')).toBe('Dec 31, 2026 to Jan 1, 2027');
    expect(dateRange('2027-01-16', '')).toBe('Jan 16, 2027');
    expect(dateRange('', '')).toBe('');
    for (const [a, b] of [['2027-01-16', '2027-03-02'], ['2027-01-01', '2028-01-01']]) expect(dateRange(a, b)).not.toMatch(/[-\u2013\u2014]/);
  });
});

describe('the simulator button', () => {
  const home = (session: DeskInfo['session']) => {
    const desk = stubDesk({ session, library: library({ home: true, currentId: null }) });
    return text(render(desk, <EventsHome onRequest={() => {}} />));
  };
  const w = window as { openarena?: unknown };
  afterEach(() => void delete w.openarena);

  it('is in the desktop app only, and there for everyone, with no sign-in', () => {
    expect(home(null)).not.toContain('Simulate an event');
    w.openarena = { desktop: { simulation: {} } };
    expect(home(null)).toContain('Simulate an event');
    expect(home({ role: 'admin', expiresAt: '2026-12-21T00:00:00Z' })).toContain('Simulate an event');
  });

  it('asks for the program and the speed, and says when the simulator is missing', () => {
    const html = renderToString(<SimulateDialog programs={[{ programId: 'a', displayName: 'Program A' }]} onClose={() => {}} />);
    expect(text(html)).toMatch(/Program A.*Real time.*Waiting 4 times as short.*No waiting.*Start simulation/);
    expect(text(html)).not.toMatch(DASH);
    expect(text(renderToString(<SimulateDialog programs={[]} onClose={() => {}} />))).toContain('The simulator is missing');
  });
});

describe('the events table', () => {
  it('shows dates, mode, and the setup, damaged, and same-key badges', () => {
    const html = render(
      stubDesk(),
      <EventTable
        desk={stubDesk()}
        events={[summary({}), summary({ id: 'half', name: '', status: 'setup', fieldSystemMode: null }), summary({ id: 'broken', status: 'damaged' }), summary({ id: 'twin', keyClash: true })]}
        action={(e) => <button type="button">{e.id}</button>}
      />,
    );
    const t = text(html);
    expect(t).toContain('Jan 16 to 17, 2027');
    expect(t).toContain('All-in-one');
    expect(t).toContain('Setup not finished');
    expect(t).toContain('Cannot read its settings');
    expect(t).toContain('Same key as another event');
    expect(t).toContain('Not named yet');
    expect(t).toContain('Never');
    expect(t).not.toMatch(DASH);
  });
});

describe('the File menu', () => {
  it('has New, Open (Ctrl+O), Close, and Recent events with the open one checked and disabled', () => {
    const seen: unknown[] = [];
    const items = eventMenuItems(library(), (r) => seen.push(r));
    const labels = items.map((i) => ('label' in i ? i.label : i.kind));
    expect(labels).toEqual(['New event', 'Open event', 'Close event', 'Recent events', 'Shop practice B', 'Shop practice A', 'sep']);
    expect(items[1]).toMatchObject({ shortcut: 'Ctrl+O' });
    expect(items[3]).toMatchObject({ kind: 'title' });
    expect(items[4]).toMatchObject({ checked: true, disabled: true, desc: 'shop-practice-b, Jan 16 to 17, 2027' });
    expect(items[5]).toMatchObject({ checked: false, disabled: false, desc: 'shop-practice-a, Jan 31 to Feb 1, 2027' });
    (items[5] as { onSelect(): void }).onSelect();
    expect(seen).toEqual([{ kind: 'open', id: 'shop-a' }]);
  });

  it('disables Close event on the Events home', () => {
    expect(eventMenuItems(library({ home: true, currentId: null }), () => undefined)[2]).toMatchObject({ label: 'Close event', disabled: true });
  });

  it('a pinned run shows the three items disabled with the reason; an older core shows none', () => {
    const why = 'This run opens one event folder, so it cannot switch events.';
    const items = eventMenuItems(library({ enabled: false, pinnedSays: why, recent: [] }), () => undefined);
    expect(items.slice(0, 3)).toEqual([expect.objectContaining({ label: 'New event', disabled: true, desc: why }), expect.objectContaining({ label: 'Open event', disabled: true, desc: why }), expect.objectContaining({ label: 'Close event', disabled: true, desc: why })]);
    expect(eventMenuItems(undefined, () => undefined)).toEqual([]);
  });
});

describe('the confirm dialog', () => {
  it('warns about robot control and a running match, notes a loaded match, and carries Stop All', () => {
    const desk = stubDesk();
    const state = stateWith('test', { pm3: 'running', pm4: 'loaded' });
    const notes = confirmNotes('open', state, false);
    expect(notes.blocked).toBeNull();
    expect(notes.warn[0]).toMatch(/^Robot control is on\. OpenArena presses Stop All, waits up to 2 seconds/);
    expect(notes.warn[1]).toBe('Practice 3 is running. Stop All aborts it. When this event is open again, a head referee decides whether to replay it.');
    expect(notes.info).toEqual(['Practice 4 is loaded. It waits, as it is, until this event is open again.']);
    const t = text(render(desk, <ConfirmSwitch kind="open" target={summary({})} state={state} desk={desk} onCancel={() => undefined} onDone={() => undefined} />));
    expect(t).toContain('Open another event');
    expect(t).toContain('OpenArena closes Practice B and opens Shop practice A.');
    expect(t).toContain('Tablets and other devices sign in again. This computer stays signed in.');
    expect(t).toContain('Stop All');
    expect(t).toContain('Open event');
    expect(t).not.toMatch(DASH);
  });

  it('is blocked while the emergency banner is up', () => {
    const desk = stubDesk();
    const state = stateWith('off', {}, true);
    expect(confirmNotes('close', state, false).blocked).toBe('The emergency banner is up. Clear it first, so no screen drops it without someone deciding to.');
    const html = render(desk, <ConfirmSwitch kind="close" target={null} state={state} desk={desk} onCancel={() => undefined} onDone={() => undefined} />);
    expect(text(html)).toContain('Screens show "No event is open" until you open an event.');
    expect(html).toMatch(/<button type="button" class="btn primary" disabled="">Close event<\/button>/);
    // Stop All is never disabled.
    expect(html).toMatch(/<button type="button" class="btn stop">/);
  });

  it('says nothing about the robot or matches on the Events home', () => {
    expect(confirmNotes('open', stateWith('test', { pm3: 'running' }), true)).toMatchObject({ warn: [], info: [] });
  });

  it('the unconfirmed STOP dialog says to treat the robot as live', () => {
    const t = text(render(stubDesk(), <UnconfirmedStop onContinue={() => undefined} />));
    expect(t).toContain('The robot did not confirm STOP');
    expect(t).toContain('Treat the robot as live. Switch the robot off, or press STOP on its Driver Hub if one is paired, before anyone goes near it.');
    expect(t).toContain('I checked the robot, continue');
    expect(t).toContain('Stop All');
    expect(t).not.toMatch(DASH);
  });

  it('says before the restart that the event closed without a backup', () => {
    const done = { robotStop: 'none', matchesAborted: [], sessionsEnded: 0, id: null } as const;
    expect([waitsForPerson({ ...done, matchesAborted: [] }), waitsForPerson({ ...done, matchesAborted: [], backupMissing: 'No backup.' })]).toEqual([false, true]);
    expect(text(render(stubDesk(), <BeforeRestart done={{ ...done, matchesAborted: [], backupMissing: 'No backup.' }} onContinue={() => undefined} />))).toContain('No backup.');
    expect(text(render(stubDesk(), <BeforeRestart done={{ ...done, robotStop: 'unconfirmed', matchesAborted: [], backupMissing: 'No backup.' }} onContinue={() => undefined} />))).toMatch(/did not confirm STOP.*No backup\./s);
  });
});

describe('the delete dialog', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('names the folder when another event looks the same', () => {
    const copy = summary({ id: 'shop-a-copy', keyClash: true });
    expect(deleteNotes(copy, null)[0]).toContain('This deletes Shop practice A (Jan 16 to 17, 2027, in the folder shop-a-copy) from this computer');
    expect(deleteNotes(summary({ movedAside: true }), null)[0]).toContain('in the folder shop-a)');
    expect(renderToString(<DeleteButton event={copy} onClick={() => undefined} />)).toContain('aria-label="Delete Shop practice A, in the folder shop-a-copy"');
    const undated = summary({ id: 'shop-a-copy', sameName: true, startDate: '', endDate: '' });
    expect(deletedSays(undated, { cleared: true, logged: true })).toBe('Shop practice A (in the folder shop-a-copy) is deleted.');
    expect(renderToString(<DeleteButton event={summary({})} onClick={() => undefined} />)).toContain('aria-label="Delete Shop practice A"');
  });

  it('reads the list again when the event is already gone, and only then', async () => {
    const reload = vi.fn();
    const answer = (status: number, body: object) => vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
    answer(409, { ok: false, says: 'That event is open.' });
    expect((await deleteEvent('shop-a', 'code', reload)).ok).toBe(false);
    answer(200, { ok: true, cleared: true, logged: true });
    expect((await deleteEvent('shop-a', 'code', reload)).ok).toBe(true);
    expect(reload).not.toHaveBeenCalled();
    answer(404, { ok: false, says: 'OpenArena cannot find that event.' });
    expect((await deleteEvent('shop-a', 'code', reload)).ok).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('in a plain browser, restarts the core and loads the page again once the new one answers', async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const started = ['old', 'new'];
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', async (path: string, init?: { body?: string }) => {
      calls.push(path);
      if (init?.body) sent.push(JSON.parse(init.body));
      if (path === '/api/desk' && calls.length === 2) throw new TypeError('the core is away');
      const body = path === '/api/core/restart' ? { ok: true, startedAt: 'old' } : { health: { startedAt: started.shift() } };
      return { ok: true, status: 200, json: async () => body };
    });
    const reload = vi.fn();
    const done = restartFromBrowser(reload);
    await vi.advanceTimersByTimeAsync(2500);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await done).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['/api/core/restart', '/api/desk', '/api/desk', '/api/desk']);
    // Only the restore button asks for the restore.
    started.push('new');
    const restore = restartFromBrowser(reload, undefined, true);
    await vi.advanceTimersByTimeAsync(1100);
    expect(await restore).toBe(true);
    expect(sent).toEqual([{}, { restore: true }]);
  });

  it('in the desktop app, does not restart the core when an emergency kept this event open', async () => {
    const restartCore = vi.fn(async (): Promise<{ ok: boolean; says?: string }> => ({ ok: true }));
    vi.stubGlobal('window', { openarena: { desktop: { restartCore } } });
    const answer = (info: Partial<EventLibraryInfo>) => vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({ library: library(info) }) }));
    answer({ switchCalledOff: true });
    expect(await restartForSwitch()).toBe(false);
    expect(restartCore).not.toHaveBeenCalled();
    answer({ restartPending: true });
    expect(await restartForSwitch()).toBe(true);
    // Another desk restarted it first: there was no emergency, so the page never says there was.
    answer({ restartPending: false });
    expect(await restartForSwitch()).toBe(true);
    expect(restartCore).toHaveBeenCalledTimes(2);
    restartCore.mockResolvedValueOnce({ ok: false, says: 'The emergency banner is up.' });
    expect(await restartForSwitch()).toBe(false);
  });

  it('the Events home says why the event of this start did not open', () => {
    const says = 'OpenArena could not open Shop practice A.';
    const home = (over: Partial<EventLibraryInfo>) => render(stubDesk({ library: library({ home: true, currentId: null, ...over }) }), <EventsHome onRequest={() => undefined} />);
    expect(home({ openFailed: says })).toContain(says);
    expect(home({})).not.toContain('could not open');
    const lost = stubDesk({ library: library({ home: true, currentId: null }), health: { ...stubDesk().health, setupRepairs: [{ file: 'library.json', keptAs: 'library-damaged-1.json', fromLog: false }] } });
    expect(text(render(lost, <EventsHome onRequest={() => undefined} />))).toContain('The file that says which event is open, library.json, was damaged. Check that the right event is open.');
  });

  it('says so and stays when the core refuses to restart or never comes back', async () => {
    vi.useFakeTimers();
    const reload = vi.fn();
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 409, json: async () => ({ says: 'A match is running.' }) }));
    expect(await restartFromBrowser(reload)).toBe(false);
    vi.stubGlobal('fetch', async (path: string) => {
      if (path === '/api/desk') throw new TypeError('gone');
      return { ok: true, status: 200, json: async () => ({ ok: true, startedAt: 'old' }) };
    });
    const lost = restartFromBrowser(reload, 5000);
    await vi.advanceTimersByTimeAsync(6000);
    expect(await lost).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  const details = (over: Partial<EventDeleteDetails> = {}): EventDeleteDetails => ({ matchesScored: 42, lastChangedAt: '2027-01-17T12:00:00.000Z', backupFolder: 'E:/OpenArena $1 backups', backup: null, ...over });

  it('names the event and its dates and what goes, and waits for the admin code', () => {
    const html = render(stubDesk(), <DeleteEvent target={summary({ restoreCopies: 1 })} onCancel={() => undefined} onGone={() => undefined} onDeleted={() => undefined} />);
    const t = text(html);
    expect(t).toContain('This deletes Shop practice A (Jan 16 to 17, 2027) from this computer: its settings, teams, schedule, scores, event log, and exports folder. This cannot be undone.');
    expect(t).toContain('A copy of this event, kept when a backup was restored, is deleted too. This event has everything in it.');
    expect(t).toContain('Type the admin code to delete it.');
    expect(t).not.toMatch(DASH);
    expect(html).toMatch(/<input[^>]*type="password"/);
    // Nothing goes before the details are read and the code is typed.
    expect(html).toMatch(/>Cancel<\/button><button type="button" class="btn danger" disabled="">Delete event<\/button>/);
  });

  it('says how many matches have scores, the last change, and the last backup or that there is none', () => {
    const body = (d: EventDeleteDetails) => text(renderToString(<DeleteSummary target={summary({})} details={d} />));
    const kept = body(details({ backup: { path: 'E:/OpenArena $1 backups/openarena-backup-shop', writtenAt: '2027-01-17T12:05:00.000Z' } }));
    expect(kept).toMatch(/42 matches have scores\. The last change was Jan 17, 2027/);
    expect(kept).toMatch(/The backup that holds the most of this event is from Jan 17, 2027.*, in E:\/OpenArena \$1 backups\/openarena-backup-shop\. It is kept\./);
    expect(body(details())).toContain('OpenArena found no backup of this event in E:/OpenArena $1 backups. Back it up first if you may need it.');
    expect(body(details({ backupFolder: null }))).toContain('OpenArena found no backup of this event.');
    expect(body(details({ backupUnknown: true }))).toContain('OpenArena could not check for a backup of this event');
    expect(body(details({ backupUnknown: true }))).not.toContain('found no backup');
    const unproven = body(details({ backup: { path: 'E:/OpenArena $1 backups/openarena-backup-shop', writtenAt: '2027-01-17T12:05:00.000Z', unproven: true } }));
    expect(unproven).toContain("in E:/OpenArena $1 backups/openarena-backup-shop, but could not check that it is this event's. Look at it first if you may need it.");
    expect(unproven).not.toContain('found no backup');
    expect(unproven).not.toMatch(DASH);
    expect(deleteNotes(summary({}), details({ matchesScored: 1, lastChangedAt: null }))[1]).toBe('1 match has a score.');
    expect(deleteNotes(summary({}), details({ matchesScored: 0, lastChangedAt: null }))[1]).toBe('No match has a score yet.');
    expect(deleteNotes(summary({}), details({ matchesScored: null }))[1]).toMatch(/^OpenArena could not read its event log/);
    expect(deleteNotes(summary({ restoreCopies: 3 }), details())[2]).toMatch(/^3 copies/);
    for (const t of [kept, body(details())]) expect(t).not.toMatch(DASH);
  });

  it('compares the backup it names with the event, and warns when the backup is behind', () => {
    const compare = { behind: true, backupScored: 1, eventScored: 4, missingMatches: ['Q2', 'Q3', 'Q4'], missingSince: '2027-01-17T12:00:00.000Z' };
    const html = (over: Partial<BackupCompare>) => renderToString(<DeleteSummary target={summary({})} details={details({ backup: { path: 'E:/b', writtenAt: null, compare: { ...compare, ...over } } })} />);
    expect(text(html({}))).toContain('This backup has 1 scored match. This event has 4.');
    expect(text(html({}))).toMatch(/Not in this backup: the scores of Q2, Q3, and Q4, and everything else entered since Jan 17, 2027/);
    expect(html({})).toContain('cd-callout warn');
    const equal = html({ behind: false, backupScored: 4, missingMatches: [], missingSince: null });
    expect(text(equal)).toContain('This backup has 4 scored matches. This event has 4.');
    expect(equal).not.toContain('cd-callout');
    expect(text(html({}))).not.toMatch(DASH);
  });

  it('marks a folder a restore moved aside, with its folder name, when that was, and its scored matches', () => {
    const aside = summary({ id: 'meet-before-restore-1', movedAside: true, keptAt: '2027-01-17T12:00:00.000Z', matchesScored: 4 });
    const table = (e: EventSummary) => text(render(stubDesk(), <EventTable desk={stubDesk()} events={[e]} action={() => null} />));
    expect(table(aside)).toContain('Kept from before the restore');
    expect(table(aside)).toContain('meet-before-restore-1');
    expect(table(aside)).toMatch(/Restore on Jan 17, 2027.*\. 4 scored matches\./);
    expect(table(summary({ matchesScored: 0 }))).toContain('No scored match.');
    expect(table({ ...aside, matchesScored: null })).toContain('OpenArena could not read all of its scores.');
    expect(table(summary({}))).not.toContain('scored match');
    expect(deleteNotes(aside, null)[1]).toBe('This folder was kept from before a restore. It can hold results that the restored event does not have.');
    const open = text(render(stubDesk(), <ConfirmSwitch kind="open" target={aside} state={initialState()} desk={stubDesk()} onCancel={() => undefined} onDone={() => undefined} />));
    expect(open).toContain('opens Shop practice A (kept from before the restore).');
    expect(open).toContain('What you enter in one is not in the other.');
    const [, , , , item] = eventMenuItems(library({ currentId: null, recent: [{ ...aside }] }), () => undefined);
    expect(item).toMatchObject({ desc: expect.stringContaining('Kept from before the restore') });
  });

  it('lets an event open when its log can repair its settings, and says so', () => {
    const e = summary({ status: 'damaged', repairable: true });
    expect(cannotOpen(e)).toBe(false);
    expect(cannotOpen(summary({ status: 'damaged' }))).toBe(true);
    expect(cannotOpen({ ...e, keyClash: true })).toBe(true);
    expect(renderToString(<>{rowBadges(e)}</>)).toContain('Settings file damaged, repaired when opened');
  });

  it('names an event with no name or dates by its folder', () => {
    const half = summary({ id: '2026-12-21-1', name: '', shortName: '', startDate: '', endDate: '', status: 'damaged' });
    expect(deleteNotes(half, null)[0]).toContain('This deletes the event in the folder 2026-12-21-1 from this computer');
    expect(renderToString(<DeleteButton event={half} onClick={() => undefined} />)).toContain('aria-label="Delete the event in the folder 2026-12-21-1"');
    expect(deletedSays(half, { cleared: true, logged: true })).toBe('The event in the folder 2026-12-21-1 is deleted.');
    expect(deletedSays(summary({}), { cleared: false, logged: true })).toContain('OpenArena removes them the next time it starts.');
    expect(deletedSays(summary({}), { cleared: true, logged: false })).toContain('could not add that to the event log');
  });
});

describe('the wizard with the event library', () => {
  it('titles a later event "Set up a new event" and offers Back to events', () => {
    const desk = stubDesk({ event: null, wizard: { needed: true, missing: [] }, library: library({ currentId: '2026-12-21-1' }) });
    const t = text(render(desk, <Wizard />));
    expect(t).toContain('Set up a new event');
    expect(t).toContain('Back to events');
  });

  it('keeps the first-run title for the first event and with no library', () => {
    const first = stubDesk({ event: null, wizard: { needed: true, missing: [] }, library: library({ firstEvent: true }) });
    expect(text(render(first, <Wizard />))).toContain('Set up OpenArena');
    const { library: _l, ...older } = stubDesk({ event: null, wizard: { needed: true, missing: [] } });
    const t = text(render(older as DeskInfo, <Wizard />));
    expect(t).toContain('Set up OpenArena');
    expect(t).not.toContain('Back to events');
  });
});
