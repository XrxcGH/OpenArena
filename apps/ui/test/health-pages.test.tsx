// Sources and health, and the backup and restore sections of Reports, rendered without a browser.
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { initialState, type DeskInfo, type ScreenSeen } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { EmergencyDialog, EmergencyStrip, bannerReach } from '../src/shell/alerts.js';
import { TeamImport } from '../src/pages/Teams.js';
import { DisplaysPage } from '../src/pages/Displays.js';
import { ReportsPage, RestoreSummary, StagedRestore, backupNotes, restoreRows, stagedSays } from '../src/pages/Reports.js';
import { AboutPage } from '../src/pages/About.js';
import { SourcesPage } from '../src/pages/Sources.js';
import { StatusBar } from '../src/shell/StatusBar.js';
import { certificateNote, restartWaits } from '../src/shell/status.js';

(globalThis as { window?: unknown }).window ??= {};

function stubDesk(health: Partial<DeskInfo['health']> = {}, over: Partial<DeskInfo> = {}): DeskInfo {
  return {
    dataDir: 'data',
    session: { role: 'admin', roles: ['admin'], expiresAt: '2026-01-02T00:00:00Z' },
    sources: [{ id: 'field', name: 'Field', kind: 'field', state: 'live', says: 'Connected', lastGoodAt: null, eventsPerMinute: 0, errors10m: 0, domains: ['match'] }],
    health: { startedAt: '2026-01-01T00:00:00Z', lastSeq: 10, logOk: true, loopLagMs: 1, maxLoopLagMs: 4, diskFreeBytes: 50 * 1024 ** 3, diskTotalBytes: 100 * 1024 ** 3, screensConnected: 2, lastBackupAt: null, restarts: 0, ...health },
    ...over,
  } as unknown as DeskInfo;
}

function render(page: JSX.Element, desk: DeskInfo): string {
  const ctx: DeskContextValue = { desk, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };
  return renderToString(<DeskContext.Provider value={ctx}>{page}</DeskContext.Provider>);
}

const sources = (desk: DeskInfo) => render(<SourcesPage state={initialState()} />, desk);

describe('Sources and health', () => {
  it('warns Slow only while the worst lag in the window is high', () => {
    const slow = sources(stubDesk({ maxLoopLagMs: 562 }));
    expect(slow).toContain('</svg> Slow');
    expect(slow).toContain('Longest wait in the last 10 minutes');
    expect(sources(stubDesk({ maxLoopLagMs: 50 }))).not.toContain('</svg> Slow');
  });

  it('names the OpenArena computer on a second desk, which is another one', () => {
    const here = { secondDesk: { on: true, here: null } } as Partial<DeskInfo>;
    const away = { secondDesk: { on: true, here: 'Scorer table' } } as Partial<DeskInfo>;
    const lan = { loopbackUrl: 'http://127.0.0.1:8720/' } as DeskInfo['lan'];
    const about = (over: Partial<DeskInfo>) => render(<AboutPage state={initialState()} />, stubDesk({}, { lan, event: null, ...over }));
    expect(sources(stubDesk({}, here))).toContain('how this computer is doing');
    expect(sources(stubDesk({}, away))).not.toMatch(/this computer/i);
    expect(about(here)).toContain('Address on this computer');
    expect(about(away)).toContain('Address on the OpenArena computer');
  });

  it('shows its times by the event clock, as the top bar does', () => {
    for (const [timeZone, hour] of [['Asia/Tokyo', 9], ['Asia/Kolkata', 5]] as const) {
      const html = sources(stubDesk({ lastBackupAt: '2026-01-01T00:00:00Z' }, { event: { timeZone } as DeskInfo['event'] }));
      expect(html.match(new RegExp(`1/1/2026, ${hour}:\\d\\d:00`, 'g'))).toHaveLength(2);
    }
  });

  it('says when the event log is not writing', () => {
    const html = sources(stubDesk({ logOk: false }));
    expect(html).toContain('Not saving');
    expect(html).toContain('The last write to the event log failed');
  });

  it('shows a codes file it cannot read', () => {
    expect(sources(stubDesk({}, { accessFault: 'OpenArena cannot read its codes file.' }))).toContain('Cannot read');
  });

  it('calls a live source with nothing heard yet ready, not live', () => {
    const html = sources(stubDesk());
    expect(html).toContain('Ready, no data yet');
    expect(html).not.toContain('>Live<');
  });
});

it('the emergency question names the pages that do not show the banner', () => {
  const html = render(<EmergencyDialog mode="raise" state={initialState()} onClose={() => {}} />, stubDesk());
  expect(html).toContain('The front page and the test card do not show it.');
  expect(html).not.toContain('every connected screen');
});

describe('disk and certificate notices', () => {
  const flat = (html: string) => html.replace(/<!-- -->/g, '');
  const bar = (desk: DeskInfo) => flat(renderToString(<StatusBar status={{ kind: 'connecting' }} desk={desk} />));
  const damaged = stubDesk({ logDamage: [{ file: 'openarena%3Ashop.ndjson', lastGoodSeq: 41, lastGoodAt: null }] });
  const tls = (over: object, event: object | null = null) => stubDesk({}, { event, lan: { endpoints: [{ address: '10.0.0.2', category: 'production', url: 'https://10.0.0.2:8720/', listening: true, problem: null }], interfaces: [], tls: { serverFingerprint: 'AA', caFingerprint: 'BB', createdAt: null, expiresAt: null, ...over } } } as unknown as Partial<DeskInfo>);
  const NOW = Date.parse('2027-01-10T12:00:00Z');

  it('names a damaged log file and its last good entry, on the page and in the status bar', () => {
    expect(flat(sources(damaged))).toContain('The event log file openarena%3Ashop.ndjson is damaged after entry 41');
    expect(bar(damaged)).toContain('Event log damaged');
    expect(bar(stubDesk())).not.toContain('damaged');
  });

  it('says what a damaged log lost, and which backup still has it', () => {
    const lost = { file: 'openarena%3Ashop.ndjson', lastGoodSeq: 41, lastGoodAt: null, missingThrough: 60, missingMatches: ['Q3', 'Q4'] };
    const text = flat(sources(stubDesk({ logDamage: [{ ...lost, backup: { name: 'b', path: 'D:/backups/b', writtenAt: null, throughSeq: 58 } }] })));
    expect(text).toContain('is damaged after entry 41. It had entries up to 60,');
    expect(text).toContain('These results are missing or older: Q3, Q4. The backup in D:/backups/b still has entries up to 58. Before the next match, open Reports, check that backup, and restore it.');
    expect(text).not.toContain('make those changes again');
    expect(flat(sources(stubDesk({ logDamage: [{ ...lost, backup: { name: 'b', path: 'D:/backups/b', writtenAt: null, throughSeq: 58 }, setupChanged: true }] })))).toContain('and restore it. OpenArena keeps the damaged file. The team list or the event settings are not the same as in that backup');
    const alone = flat(sources(stubDesk({ logDamage: [{ ...lost, missingMatches: [], backup: null }] })));
    expect(alone).not.toContain('These results');
    expect(alone).toContain('OpenArena found no backup that has them. Check the results against the paper score sheets');
    const unread = flat(sources(stubDesk({ logDamage: [{ ...lost, backup: null, backupsUnread: true }] })));
    expect(unread).not.toContain('found no backup');
    expect(unread).toContain('OpenArena could not read the backup folder, so there may be a backup that has more.');
  });

  it('never says to restore a backup that would take out newer entries', () => {
    const d = { file: 'openarena%3Ashop.ndjson', lastGoodSeq: 41, lastGoodAt: null, missingThrough: 60, missingMatches: ['Q3'], backup: { name: 'b', path: 'D:/backups/b', writtenAt: null, throughSeq: 58 }, onlyLook: true };
    const some = flat(sources(stubDesk({ logDamage: [d] })));
    expect(some).toContain('These results are missing or older: Q3. The event went on since, so do not restore the backup in D:/backups/b');
    expect(some).not.toContain('and restore it');
    const none = flat(sources(stubDesk({ logDamage: [{ ...d, missingMatches: [] }] })));
    expect(none).toContain('Every match with a result in it has a result again.');
    expect(none).not.toContain('and restore it');
  });

  it('names a damaged setup file and where it is kept, on the page and in the status bar', () => {
    const repaired = stubDesk({ setupRepairs: [{ file: 'event.json', keptAs: 'event-damaged-1.json', fromLog: true }] });
    expect(flat(sources(repaired))).toContain('The damaged file is kept in the event folder as event-damaged-1.json.');
    expect(bar(repaired)).toContain('Event file damaged');
    const missing = stubDesk({ setupRepairs: [{ file: 'teams.json', keptAs: null, fromLog: true }] });
    expect(flat(sources(missing))).toContain('The team list file, teams.json, was missing or empty');
    expect(bar(missing)).toContain('Event file missing');
    const machine = (file: string) => stubDesk({ setupRepairs: [{ file, keptAs: `${file}-kept`, fromLog: false }] });
    expect(flat(sources(machine('settings.json')))).toContain('was damaged, so OpenArena started with the settings of a new computer. On the Displays page, pick the networks and the port again');
    expect(flat(sources(machine('library.json')))).toContain('The damaged file is kept in the machine folder, beside the events folder, as library.json-kept.');
    for (const f of ['settings.json', 'library.json']) expect(bar(machine(f))).toContain('Settings file damaged');
    const level = stubDesk({ setupRepairs: [{ file: 'event.json', keptAs: null, fromLog: true, level: { was: 'DISTRICT CHAMP', now: 'REGIONAL OR DISTRICT' } }] });
    expect(flat(sources(level))).toContain('so OpenArena uses REGIONAL OR DISTRICT again. If DISTRICT CHAMP is right, open Results and rankings and count the ranking again.');
    expect(flat(sources(level))).not.toContain('Event file damaged');
    expect(bar(level)).toContain('Event level set back');
  });

  it('says a start file that failed loses no score', () => {
    const html = flat(sources(stubDesk({ snapshotOk: false })));
    expect(html).toContain('Every score is still in the event log.');
    expect(html).not.toContain('Not saving');
    expect(bar(stubDesk({ snapshotOk: false }))).toContain('Disk write failed');
  });

  it('says when OpenArena made a new certificate', () => {
    const desk = tls({ authorityReplacedAt: '2027-01-10T00:00:00Z', authorityRenewsAt: '2028-01-10T00:00:00Z' });
    expect(certificateNote(desk, NOW)).toContain('OpenArena made a new security certificate');
    expect(flat(sources(desk))).toContain('OpenArena made a new security certificate');
    expect(bar(desk)).toContain('New certificate');
  });

  it.each([
    [{ authorityReplacedAt: '2026-10-01T00:00:00Z', authorityWhy: 'upgraded' }, 'set up before refuse to connect', 'New certificate'],
    [{ authorityReplacedAt: '2026-10-01T00:00:00Z', authorityWhy: 'lost' }, 'missing or damaged', 'New certificate'],
    [{ oldAuthorityUntil: '2027-01-12T00:00:00Z' }, 'A new or changed network address ends it sooner.', 'Old certificate'],
    [{ authorityHeld: true, authorityExpiresAt: '2027-01-20T12:00:00Z', authorityRenewsAt: '2026-12-21T12:00:00Z' }, 'keeps its security certificate for this event', null],
  ])('says what changed or ends: %o', (over, words, inBar) => {
    const desk = tls(over);
    expect(certificateNote(desk, NOW)).toContain(words);
    expect(certificateNote(desk, NOW)).not.toContain('{date}');
    if (inBar) expect(bar(desk)).toContain(inBar);
  });

  it('says when an old key could not be removed', () => {
    expect(bar(tls({ oldKeyLeft: true }))).toContain('Old certificate key');
  });

  it('shows the root to install, who refused it, and how to remove an old one', () => {
    const displays = (over: object) => flat(render(<DisplaysPage state={initialState()} />, { ...tls(over), app: { port: 8731, bindings: [] }, sessions: [], adminCode: { set: true, isDefault: false }, wizard: { needed: false, missing: [] } } as unknown as DeskInfo));
    const html = displays({ authorityName: 'OpenArena local root (2027-01-10 AB12)', authorityReplacedAt: '2027-01-09T00:00:00Z', authorityWhy: 'upgraded', refused: ['10.0.0.31', '10.0.0.32'] });
    expect(html).toContain('<dd>OpenArena local root (2027-01-10 AB12)</dd>');
    expect(html).toContain('do not trust the certificate yet: 10.0.0.31, 10.0.0.32.');
    expect(html).toContain('Every device is set up');
    expect(html).toContain('Keep OpenArena local root (2027-01-10 AB12).');
    expect(html).toContain('Fire tablet');
    // While the old certificate still serves the event, nothing asks to remove it.
    expect(displays({ authorityName: 'OpenArena local authority (old)', oldAuthorityUntil: '2027-01-12T00:00:00Z' })).not.toContain('To remove an old certificate');
  });

  it('points to Networks below, not to itself, while only this computer is served', () => {
    const desk = { ...tls({}), lan: { ...tls({}).lan, endpoints: [] }, app: { port: 8731, bindings: [] }, sessions: [], adminCode: { set: true, isDefault: false }, wizard: { needed: false, missing: [] } } as unknown as DeskInfo;
    const html = flat(render(<DisplaysPage state={initialState()} />, desk));
    expect(html).toContain('under Networks below');
    expect(html).not.toContain('on the Displays page.');
  });

  it('warns before a new certificate is due, sooner when it falls before the event ends', () => {
    const renews = (at: string, endDate: string | null = null) => certificateNote(tls({ authorityReplacedAt: null, authorityRenewsAt: at }, endDate ? { endDate } : null), NOW);
    expect(renews('2027-02-01T12:00:00Z')).toContain('makes a new security certificate');
    expect(renews('2027-04-01T12:00:00Z')).toBeNull();
    expect(renews('2027-04-01T12:00:00Z', '2027-04-03')).toContain('makes a new security certificate');
    expect(renews('2027-04-01T12:00:00Z', '2027-02-06')).toBeNull();
    expect(renews('2027-04-01T12:00:00Z', '2026-12-01')).toBeNull();
    expect(certificateNote(tls({}), NOW)).toBeNull();
  });
});

describe('Reports, backup and restore', () => {
  it('checks a backup before a restore, with no one-click restore', () => {
    const html = render(<ReportsPage state={initialState()} />, stubDesk());
    expect(html).toContain('Check this backup');
    expect(html).not.toContain('Restore at next start');
    expect(html).toContain('Schedule, with match names');
  });

  it('turns warnings and failures into notes', () => {
    const failed = backupNotes({ says: null, lastBackup: { at: '2026-01-01T10:00:00Z', ok: false, reason: 'The backup folder could not be written.', locationLabel: 'USB' } });
    expect(failed).toHaveLength(1);
    expect(failed[0]!.kind).toBe('err');
    expect(failed[0]!.text).toMatch(/The last backup failed at .*: The backup folder could not be written\./);
    expect(backupNotes({ says: null, lastBackup: null, warnings: ['Same drive.'] })).toEqual([{ kind: 'warn', text: 'Same drive.' }]);
    const restore = backupNotes({ says: null, lastBackup: null, restoreFailure: { from: 'usb', problems: ['Could not copy.'], at: '' } });
    expect(restore[0]).toMatchObject({ kind: 'err', text: 'The restore from usb did not finish: Could not copy. The event folder is as it was before.' });
    const kept = backupNotes({ says: null, lastBackup: null, restoreFailure: { from: 'usb', problems: ['Could not copy.'], at: '', keptIn: 'shop-before-restore-1' } });
    expect(kept[0]!.text).toBe('The restore from usb did not finish: Could not copy. OpenArena could not put the event back in its folder. Everything in it is kept beside that, in the folder shop-before-restore-1.');
  });

  it('lists what the backup holds', () => {
    expect(restoreRows({ eventKey: 'shop', writtenAt: null, throughSeq: 42, files: 3 }).map(([k]) => k)).toEqual(['Event key', 'Written', 'Through log entry', 'Files']);
    expect(restoreRows({ eventKey: 'shop', writtenAt: null, throughSeq: 42, files: 3 })[2]).toEqual(['Through log entry', '42']);
  });
});

describe('the prepared restore', () => {
  it('tells one that ran and failed apart from one that never ran', () => {
    expect(stagedSays({ label: 'usb', armed: true }, true)).toBe('A restore from usb is ready. It runs only when you press Restart now and restore. After any other close or restart, it still waits here.');
    expect(stagedSays({ label: 'usb', armed: false }, false)).toBe('The restore from usb did not run. Prepare it again, or cancel it.');
    expect(stagedSays({ label: 'usb', armed: false }, true)).toBe('The restore from usb did not finish. Prepare it again, or cancel it.');
    // The banner is why it cannot run.
    expect(stagedSays({ label: 'usb', armed: false }, false, true)).toContain('The emergency banner is up.');
  });
});

describe('the restore question', () => {
  const info = { eventKey: 'shop', writtenAt: null, throughSeq: 1, files: 3 };
  const compare = { behind: true, backupScored: 1, eventScored: 4, missingMatches: ['Q2', 'Q3', 'Q4'], missingSince: '2027-01-17T12:00:00.000Z' };
  const ask = (over: object, keptIn: string | null = null) => renderToString(<RestoreSummary info={{ ...info, compare: { ...compare, ...over }, keptIn }} />).replace(/<!-- -->/g, '').replace(/&quot;/g, '"');

  it('says that the backup is behind, what will be missing, and where the open event is kept', () => {
    const html = ask({});
    expect(html).toContain('This backup has 1 scored match. The open event has 4.');
    expect(html).toMatch(/Missing after the restore: the scores of Q2, Q3, and Q4, and everything else entered since Jan 17, 2027/);
    expect(html).toContain('The open event is kept as it is now. After the restore, find it on the Events page and under File, Open event, marked "Kept from before the restore".');
    expect(html).toContain('cd-callout warn');
    expect(html).not.toMatch(/[\u2013\u2014]/);
    expect(ask({}, 'D:/shop')).toContain('find it in a folder with "before-restore" in its name, in D:/shop.');
    expect(ask({ missingMatches: ['Q4'] })).toContain('the score of Q4, and everything else');
    expect(ask({ missingMatches: Array.from({ length: 30 }, (_, i) => `Q${i + 1}`) })).toContain('Q6, Q7, and 23 more');
    expect(ask({ backupScored: 4, missingMatches: [] })).toMatch(/Missing after the restore: everything entered since Jan 17, 2027/);
  });

  it('names matches the way every other page does, not by their keys', () => {
    expect(ask({ missingMatches: ['qm2', 'qm3', 'sf3m1', 'f1m1'] })).toContain('the scores of Q2, Q3, M3, and F1, and everything else');
  });

  it('says since when by the event clock', () => {
    const html = (timeZone: string) => renderToString(<RestoreSummary info={{ ...info, compare }} timeZone={timeZone} />);
    expect(html('Asia/Tokyo')).toMatch(/since Jan 17, 2027, 9:00/);
    expect(html('Asia/Kolkata')).toMatch(/since Jan 17, 2027, 5:30/);
    expect(restoreRows({ eventKey: 'shop', writtenAt: '2027-01-17T12:00:00.000Z', throughSeq: 1, files: 3 }, 'Asia/Tokyo')[1]![1]).toMatch(/9:00:00/);
  });

  it('says first that the backup is from a different event', () => {
    const html = renderToString(<RestoreSummary info={{ ...info, compare, otherEvent: 'A different event.' }} />);
    expect(html.indexOf('A different event.')).toBeGreaterThan(-1);
    expect(html.indexOf('A different event.')).toBeLessThan(html.indexOf('This backup has'));
  });

  it('names each setup file the backup lacks, and what happens then', () => {
    expect(ask({})).not.toContain('This backup has no');
    const html = renderToString(<RestoreSummary info={{ ...info, missing: [{ file: 'event.json', inLog: true }, { file: 'teams.json', inLog: false }] }} />).replace(/<!-- -->/g, '');
    expect(html).toContain('This backup has no event settings file, event.json. OpenArena makes it from the event log in the backup.');
    expect(html).toContain('This backup has no team list file, teams.json. After the restore the team list is empty');
  });

  it('says when only the settings or the team list are older', () => {
    expect(ask({ backupScored: 4, missingMatches: [], missingSince: null })).toContain('Missing after the restore: changes to the event settings or the team list.');
  });

  it('raises no alarm when the backup is equal or ahead', () => {
    for (const eventScored of [0, 4, 3]) {
      const html = ask({ behind: false, backupScored: 4, eventScored, missingMatches: [], missingSince: null });
      expect(html).toContain(`This backup has 4 scored matches. The open event has ${eventScored || 'none'}.`);
      expect(html).not.toContain('cd-callout');
      expect(html).not.toContain('Missing');
    }
  });

  it('never says a count it does not have', () => {
    expect(ask({ behind: false, backupScored: null })).toContain('OpenArena could not read all of this backup, so it cannot say how many scored matches it has.');
    expect(ask({ behind: false, backupScored: null })).toContain('cd-callout warn');
    expect(ask({ eventScored: null, missingMatches: [], missingSince: null })).toContain('OpenArena could not read all of the log of the open event');
  });
});

describe('a restore that waits for its comparison', () => {
  const waiting = (compareState: 'done' | 'busy' | 'failed') => render(<StagedRestore staged={{ label: 'usb', armed: true, compare: null, compareState }} failed={false} banner={false} restart={() => {}} cancel={() => {}} cancelBusy={false} />, stubDesk());
  const restart = (html: string) => /<button[^>]*>Restart now and restore/.exec(html)![0];

  it('says that it is still comparing, and the button waits', () => {
    const html = waiting('busy');
    expect(html).toContain('OpenArena is still comparing this backup with the open event.');
    expect(restart(html)).toContain('disabled');
  });

  it('says when it could not compare, and the button works', () => {
    const html = waiting('failed');
    expect(html).toContain('OpenArena could not compare this backup with the open event, so results may be missing from it.');
    expect(restart(html)).not.toContain('disabled');
  });

  it('has a working button and neither line once compared', () => {
    const html = waiting('done');
    expect(html).not.toContain('compar');
    expect(restart(html)).not.toContain('disabled');
  });
});

describe('files in the desktop app', () => {
  const w = globalThis as unknown as { window: { openarena?: unknown } };
  const inApp = () => void (w.window.openarena = { desktop: { showSaved: async () => {}, openCsv: async () => ({ ok: false }) } });
  afterEach(() => void delete w.window.openarena);

  it('names the folder exports go to, and opens it', () => {
    inApp();
    const html = render(<ReportsPage state={initialState()} />, stubDesk()).replace(/<!-- -->/g, '');
    expect(html).toContain('Files are saved in the exports folder of this event: data');
    expect(html).toContain('Open folder');
  });

  it('never opens a file through the page, whose file window blocks Stop All', () => {
    const desk = stubDesk({}, { programs: [], wizard: { needed: false, missing: [] } });
    const inBrowser = render(<TeamImport />, desk);
    expect(inBrowser).not.toContain('type="file"');
    expect(inBrowser).toContain('drop a CSV file on this page');
    inApp();
    expect(render(<TeamImport />, desk)).not.toContain('type="file"');
  });
});

describe('an emergency banner', () => {
  it('says how many screens show it, and to tell people when no public one does', () => {
    const says = (...kinds: ScreenSeen['kind'][]) => bannerReach(kinds.map((kind) => ({ kind }))).says;
    expect(says()).toBe('No public screen is connected. Tell people yourself.');
    expect(says('front', 'testcard', 'other')).toBe('No public screen is connected. Tell people yourself.');
    expect(says('ref', 'score')).toBe('No public screen is connected. Tell people yourself. Sent to 2 tablets.');
    expect(says('display')).toBe('Sent to 1 public screen.');
    expect(says('display', 'pit', 'timer', 'ref', 'front')).toBe('Sent to 3 public screens and 1 tablet.');
    const s = initialState();
    s.alerts.emergency = { kind: 'hold', message: 'Please wait.', raisedAt: '2026-10-10T17:00:00Z' } as never;
    expect(render(<EmergencyStrip state={s} onClear={() => {}} />, { ...stubDesk({}), screens: [] })).toContain('No public screen is connected. Tell people yourself.');
  });
});

describe('a Stop All or banner the log does not have yet', () => {
  it('says so on the desk until it is saved', () => {
    const strip = (unsaved: number) => render(<EmergencyStrip state={initialState()} onClear={() => {}} />, stubDesk({ logOk: unsaved === 0, unsaved }));
    expect(strip(2)).toContain('it is not saved to the event log yet');
    expect(strip(0)).toBe('');
    const lost = render(<EmergencyStrip state={initialState()} onClear={() => {}} />, stubDesk({ logOk: false, unsaved: 1, unsavedKept: false }));
    expect(lost).toContain('If OpenArena stops or restarts now');
  });

  it('holds a restart from the desk, which could leave no core and no Stop All', () => {
    const wait = (health: Partial<DeskInfo['health']>) => restartWaits(stubDesk(health).health);
    expect(wait({})).toBeNull();
    expect(wait({ unsaved: 0, unsavedKept: true })).toBeNull();
    expect(wait({ unsaved: 1, unsavedKept: true })).toContain('might not start again');
    expect(wait({ unsaved: 1, unsavedKept: false })).toContain('a match that stopped or ended shows as running again');
  });
});
