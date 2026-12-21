// Sources and health, and the backup and restore sections of Reports, rendered without a browser.
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { initialState, type DeskInfo } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { ReportsPage, backupNotes, restoreRows } from '../src/pages/Reports.js';
import { SourcesPage } from '../src/pages/Sources.js';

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
