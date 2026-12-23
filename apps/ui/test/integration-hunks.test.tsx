// The cross-lane hunks the integration pass applied: the status bar's backup fault,
// the abort and danger button looks, and the Roles lockout rows in words.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { initialState, type DeskInfo, type OpenArenaState } from '@openarena/domain';
import { StatusBar } from '../src/shell/StatusBar.js';

const src = (...p: string[]) => readFileSync(join(__dirname, '..', 'src', ...p), 'utf8');

function withBackup(ok: boolean | null): OpenArenaState {
  const s = initialState();
  s.ops = { ...s.ops, lastBackup: ok === null ? null : { at: '2026-01-01T00:00:00Z', throughSeq: 4, ok, locationLabel: 'This computer', reason: ok ? null : 'The folder is gone.' } };
  return s;
}

const bar = (state: OpenArenaState) => renderToString(<StatusBar status={{ kind: 'up', state, version: '0.0.0-test' }} desk={null} />).replace(/<!-- -->/g, '');

describe('status bar backup fault', () => {
  it('shows Backup failed only when the last backup failed', () => {
    expect(bar(withBackup(false))).toContain('Backup failed');
    expect(bar(withBackup(true))).not.toContain('Backup failed');
    expect(bar(withBackup(null))).not.toContain('Backup failed');
  });
});

describe('status bar codes file fault', () => {
  it('shows Codes file unreadable only while the core reports an access fault', () => {
    const health = { startedAt: '2026-12-20T00:00:00Z', lastSeq: 1, logOk: true, loopLagMs: 1, maxLoopLagMs: 1, diskFreeBytes: null, diskTotalBytes: null, screensConnected: 0, lastBackupAt: null, restarts: 0 };
    const desk = (fault: string | null) => ({ version: '0.0.0-test', event: null, health, accessFault: fault }) as unknown as DeskInfo;
    const one = (fault: string | null) => renderToString(<StatusBar status={{ kind: 'connecting' }} desk={desk(fault)} />).replace(/<!-- -->/g, '');
    expect(one('The codes file cannot be read.')).toContain('Codes file unreadable');
    expect(one(null)).not.toContain('Codes file unreadable');
  });
});

describe('button looks from the type lane', () => {
  it('Abort on Matches uses the abort look, never the robot stop look', () => {
    const m = src('pages', 'Matches.tsx');
    expect(m).toMatch(/<OfficialButton label="Abort" verb="abort" className="btn abort"/);
  });

  it('the correct-anyway confirm on Results is a danger button', () => {
    const r = src('pages', 'Results.tsx');
    expect(r).toMatch(/className="btn danger"[^\n]*\n\s*Yes, correct it anyway/);
    expect(r).not.toContain('btn stop');
  });

  it('a failed backup after a commit is a warning toast on Matches', () => {
    expect(src('pages', 'Matches.tsx')).toContain('Committed, but the backup failed: ');
  });
});

describe('Roles lockout rows', () => {
  it('names the network and this computer in words and explains the counts', () => {
    const r = src('pages', 'Roles.tsx');
    expect(r).toContain("network: 'New devices on the network (slowed, not locked)'");
    expect(r).toContain("'this-computer': 'This computer'");
    expect(r).toContain('Signed-in devices and this computer are never locked out by others.');
  });
});
