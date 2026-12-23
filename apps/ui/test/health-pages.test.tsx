// Sources and health, and the backup and restore sections of Reports, rendered without a browser.
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { initialState, type DeskInfo } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { DisplaysPage } from '../src/pages/Displays.js';
import { ReportsPage, backupNotes, restoreRows } from '../src/pages/Reports.js';
import { SourcesPage } from '../src/pages/Sources.js';
import { StatusBar } from '../src/shell/StatusBar.js';
import { certificateNote } from '../src/shell/status.js';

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
    expect(slow).toContain('! Slow');
    expect(slow).toContain('worst in the last 10 minutes');
    expect(sources(stubDesk({ maxLoopLagMs: 50 }))).not.toContain('! Slow');
  });

  it('says when the event log is not writing', () => {
    const html = sources(stubDesk({ logOk: false }));
    expect(html).toContain('Not writing');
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

describe('disk and certificate notices', () => {
  const flat = (html: string) => html.replace(/<!-- -->/g, '');
  const bar = (desk: DeskInfo) => flat(renderToString(<StatusBar status={{ kind: 'connecting' }} desk={desk} />));
  const damaged = stubDesk({ logDamage: [{ file: 'openarena%3Ashop.ndjson', lastGoodSeq: 41, lastGoodAt: null }] });
  const tls = (over: object, event: object | null = null) => stubDesk({}, { event, lan: { endpoints: [{ address: '10.0.0.2', category: 'production', url: 'https://10.0.0.2:8720/', listening: true, problem: null }], interfaces: [], tls: { serverFingerprint: 'AA', caFingerprint: 'BB', createdAt: null, expiresAt: null, ...over } } } as unknown as Partial<DeskInfo>);
  const NOW = Date.parse('2027-01-10T12:00:00Z');

  it('names a damaged log file and its last good entry, on the page and in the status bar', () => {
    expect(flat(sources(damaged))).toContain('The event log file openarena%3Ashop.ndjson is damaged after entry 41');
    expect(bar(damaged)).toContain('✕ Event log damaged');
    expect(bar(stubDesk())).not.toContain('damaged');
  });

  it('says a start file that failed loses no score', () => {
    const html = flat(sources(stubDesk({ snapshotOk: false })));
    expect(html).toContain('Every score is still in the event log.');
    expect(html).not.toContain('Not writing');
    expect(bar(stubDesk({ snapshotOk: false }))).toContain('! Disk write failed');
  });

  it('says when OpenArena made a new certificate', () => {
    const desk = tls({ authorityReplacedAt: '2027-01-10T00:00:00Z', authorityRenewsAt: '2028-01-10T00:00:00Z' });
    expect(certificateNote(desk, NOW)).toContain('OpenArena made a new security certificate');
    expect(flat(sources(desk))).toContain('OpenArena made a new security certificate');
    expect(bar(desk)).toContain('! New certificate');
  });

  it.each([
    [{ authorityReplacedAt: '2026-10-01T00:00:00Z', authorityWhy: 'upgraded' }, 'set up before refuse to connect', '! New certificate'],
    [{ authorityReplacedAt: '2026-10-01T00:00:00Z', authorityWhy: 'lost' }, 'missing or damaged', '! New certificate'],
    [{ oldAuthorityUntil: '2027-01-12T00:00:00Z' }, 'keep working with the old security certificate until', '! Old certificate'],
    [{ authorityHeld: true, authorityExpiresAt: '2027-01-20T12:00:00Z', authorityRenewsAt: '2026-12-21T12:00:00Z' }, 'keeps its security certificate for this event', null],
  ])('says what changed or ends: %o', (over, words, inBar) => {
    const desk = tls(over);
    expect(certificateNote(desk, NOW)).toContain(words);
    expect(certificateNote(desk, NOW)).not.toContain('{date}');
    if (inBar) expect(bar(desk)).toContain(inBar);
  });

  it('says when an old key could not be removed', () => {
    expect(bar(tls({ oldKeyLeft: true }))).toContain('! Old certificate key');
  });

  it('shows the root to install, who refused it, and how to remove an old one', () => {
    const displays = (over: object) => flat(render(<DisplaysPage state={initialState()} />, { ...tls(over), app: { port: 8731, bindings: [] } } as unknown as DeskInfo));
    const html = displays({ authorityName: 'OpenArena local root (2027-01-10 AB12)', authorityReplacedAt: '2027-01-09T00:00:00Z', authorityWhy: 'upgraded', refused: ['10.0.0.31', '10.0.0.32'] });
    expect(html).toContain('<dd>OpenArena local root (2027-01-10 AB12)</dd>');
    expect(html).toContain('do not trust the certificate yet: 10.0.0.31, 10.0.0.32.');
    expect(html).toContain('Every device is set up');
    expect(html).toContain('Keep OpenArena local root (2027-01-10 AB12).');
    expect(html).toContain('Fire tablet');
    // While the old certificate still serves the event, nothing asks to remove it.
    expect(displays({ authorityName: 'OpenArena local authority (old)', oldAuthorityUntil: '2027-01-12T00:00:00Z' })).not.toContain('To remove an old certificate');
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
  });

  it('lists what the backup holds', () => {
    expect(restoreRows({ eventKey: 'shop', writtenAt: null, throughSeq: 42, files: 3 }).map(([k]) => k)).toEqual(['Event key', 'Written', 'Through log entry', 'Files']);
    expect(restoreRows({ eventKey: 'shop', writtenAt: null, throughSeq: 42, files: 3 })[2]).toEqual(['Through log entry', '42']);
  });
});
