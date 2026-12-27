// Lost results are said openly: over the pages people work on, in the ready check, in the status bar, and before a start.
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initialState, readinessItems, type DeskInfo, type LogDamage } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { hostLossAsk, lossAskStore } from '../src/lib/lossAsk.js';
import { post } from '../src/pages/allinone/client.js';
import { ReportsPage } from '../src/pages/Reports.js';
import { LogLossNotice, logLossSays, readyHint } from '../src/shell/LogLoss.js';
import { StatusBar } from '../src/shell/StatusBar.js';

const loss: LogDamage = { file: 'openarena%3Ashop.ndjson', lastGoodSeq: 41, lastGoodAt: null, missingThrough: 58, missingMatches: ['Q3', 'Q4'], backup: { name: 'b', path: 'D:/backups/b', writtenAt: null, throughSeq: 58 } };
const stubDesk = (logDamage: LogDamage[], health: Partial<DeskInfo['health']> = {}): DeskInfo =>
  ({ dataDir: 'data', session: { role: 'admin', roles: ['admin'], expiresAt: '2030-01-02T00:00:00Z' }, adminCode: { set: true, isDefault: false }, event: null, teams: [], health: { logOk: true, diskFreeBytes: null, screensConnected: 0, restarts: 0, logDamage, ...health } }) as unknown as DeskInfo;
const render = (node: JSX.Element, desk: DeskInfo): string => {
  const ctx: DeskContextValue = { desk, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };
  return renderToString(<DeskContext.Provider value={ctx}>{node}</DeskContext.Provider>).replace(/<!-- -->/g, '');
};
const notice = (page: string, d: LogDamage) => render(<LogLossNotice page={page} />, stubDesk([d]));
const bar = (desk: DeskInfo) => render(<StatusBar status={{ kind: 'connecting' }} desk={desk} />, desk);

afterEach(() => vi.unstubAllGlobals());

describe('results that the event log lost', () => {
  it('are named on Overview, Matches, Results, and Reports, with the way to the backup', () => {
    for (const page of ['overview', 'matches', 'results', 'reports']) expect(notice(page, loss)).toContain('These results are missing or older: Q3, Q4.');
    expect(notice('overview', loss)).toContain('Open this backup on Reports');
    expect(notice('teams', loss)).toBe('');
    expect(render(<ReportsPage state={initialState()} />, stubDesk([loss]))).toContain('value="D:/backups/b"');
  });

  it('stay named after the event went on, and go once they are back or confirmed as lost', () => {
    const on = notice('matches', { ...loss, onlyLook: true, goOn: true });
    expect(on).toContain('do not restore the backup');
    expect(on).not.toContain('Open this backup');
    expect(notice('matches', { ...loss, onlyLook: true, missingMatches: [] })).toBe('');
    expect(notice('matches', { ...loss, confirmedLost: true })).toBe('');
  });

  it('are in the ready check, and no Saving works stands beside them', () => {
    const says = logLossSays(stubDesk([loss]))!;
    expect(says.tone).toBe('err');
    const input = { teams: 1, qualMatches: 1, published: true, lan: { listening: [], pending: [], problem: null }, defaultCode: false, scorers: null, screens: null, backup: null, robot: { offered: false, setting: 'off' as const } };
    expect(readinessItems({ ...input, logLoss: says })[0]).toMatchObject({ id: 'eventLog', tone: 'err', page: 'reports', says: expect.stringContaining('Q3, Q4') as string });
    expect(bar(stubDesk([loss]))).not.toContain('Saving works');
    expect(bar(stubDesk([{ ...loss, confirmedLost: true }]))).toContain('Saving works');
    expect(bar(stubDesk([{ ...loss, confirmedLost: true }]))).not.toContain('Event log damaged');
    expect(logLossSays(stubDesk([], { backupsUnread: true }))).toMatchObject({ tone: 'warn' });
    expect(logLossSays(stubDesk([]))).toBeNull();
  });
});

describe('the ready check while results are lost', () => {
  it('points to the notice, and does not repeat it', () => {
    const says = logLossSays(stubDesk([loss]))!.says;
    expect(says).toBe('These results are missing or older: Q3, Q4. The red notice on this page says what to do.');
    expect(notice('overview', loss)).not.toContain(says);
    expect(logLossSays(stubDesk([{ file: 'a.ndjson', lastGoodSeq: 41, lastGoodAt: null }]))!.says).toContain('The event log is damaged.');
  });

  it('says that the next start asks, only while it does', () => {
    expect(readyHint(stubDesk([loss]))).toContain('The next match start asks about the event log first.');
    for (const d of [[], [{ ...loss, goOn: true }], [{ ...loss, confirmedLost: true }]]) expect(readyHint(stubDesk(d))).toBe('This list never blocks a start, Stop All, or Emergency.');
  });
});

describe('a start while results are lost', () => {
  const core = (sent: string[]) => {
    let goOn = false;
    vi.stubGlobal('fetch', async (path: string) => {
      sent.push(path);
      if (path === '/api/log/loss') goOn = true;
      return goOn ? new Response('{"ok":true}') : new Response(JSON.stringify({ ok: false, code: 'lostResults', says: 'The event log lost results: Q3.' }), { status: 409 });
    });
  };

  it('asks, and starts only after a yes', async () => {
    const sent: string[] = [];
    core(sent);
    const off = hostLossAsk();
    const no = post('/api/match/start', { matchKey: 'qm5' });
    await vi.waitFor(() => expect(lossAskStore.get()?.says).toContain('Q3'));
    lossAskStore.get()!.answer(false);
    expect((await no).ok).toBe(false);
    expect(sent).toEqual(['/api/match/start']);
    const yes = post('/api/match/start', { matchKey: 'qm5' });
    await vi.waitFor(() => expect(lossAskStore.get()).not.toBeNull());
    lossAskStore.get()!.answer(true);
    expect((await yes).ok).toBe(true);
    expect(sent.slice(1)).toEqual(['/api/match/start', '/api/log/loss', '/api/match/start']);
    off();
  });
});
