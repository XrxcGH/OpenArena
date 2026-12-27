// The desk's status card control, and the wizard words for what linked mode cannot do yet.
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { blankEvent, initialState, type DeskInfo, type OpenArenaState } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { EmergencyStrip, StatusCardDialog, statusCardRequest } from '../src/shell/alerts.js';
import { buildMenus } from '../src/shell/menus.js';
import { LinkedNotice, offeredPrograms } from '../src/wizard/Wizard.js';

(globalThis as { window?: unknown }).window ??= {};

const ctx: DeskContextValue = { desk: {} as DeskInfo, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };
const render = (node: React.ReactNode) => renderToString(<DeskContext.Provider value={ctx}>{node}</DeskContext.Provider>);

function withCard(): OpenArenaState {
  const s = initialState();
  s.alerts.statusCard = { kind: 'lunch', message: '', returnAt: null, raisedAt: '2027-01-16T12:00:00.000Z' };
  return s;
}

describe('status cards from the desk', () => {
  it('names the card that is up and has a Clear button on the strip', () => {
    const html = render(<EmergencyStrip state={withCard()} onClear={() => {}} />);
    expect(html).toContain('Lunch');
    expect(html).toContain('Clear card');
  });

  it('joins the kind, the message, and the return time with one mark between them', () => {
    const s = withCard();
    const line = (message: string) => {
      s.alerts.statusCard = { kind: 'lunch', message, returnAt: '2027-01-16T12:30:00.000Z', raisedAt: '2027-01-16T12:00:00.000Z' };
      return render(<EmergencyStrip state={s} onClear={() => {}} />);
    };
    expect(line('Teams stay in queuing.')).toContain('Lunch. Teams stay in queuing. Back at');
    expect(line('Pizza is here!')).toContain('Lunch. Pizza is here! Back at');
    expect(line('Pizza')).toContain('Lunch. Pizza. Back at');
  });

  it('opens from the Event menu', () => {
    const opened: string[] = [];
    const menus = buildMenus({ inShell: true, theme: 'dark', colors: 'iris', collapsed: false, scale: 1, emergencyUp: false, matchRunning: false, go: () => {}, setTheme: () => {}, restartCore: async () => {}, openEmergency: () => {}, openStatusCard: () => opened.push('card'), eventItems: [] });
    const item = menus.find((m) => m.id === 'event')!.items().find((e) => 'label' in e && e.label === 'Show a status card…') as { onSelect: () => void };
    item.onSelect();
    expect(opened).toEqual(['card']);
  });

  it('offers a kind, one line of at most 80 characters, and a return time', () => {
    const html = render(<StatusCardDialog onClose={() => {}} />);
    for (const word of ['Lunch', 'Break', 'Technical delay', 'Field reset', 'Announcement']) expect(html).toContain(word);
    expect(html).toContain('maxLength="80"');
    expect(html).toContain('type="time"');
  });

  it('turns the typed return time into a time later today', () => {
    const now = new Date(2027, 0, 16, 11, 50);
    expect(statusCardRequest('lunch', ' Pizza ', '12:30', now, undefined)).toEqual({ body: { kind: 'lunch', message: 'Pizza', returnAt: new Date(2027, 0, 16, 12, 30).toISOString() } });
    expect(statusCardRequest('break', '', '', now, undefined)).toEqual({ body: { kind: 'break', message: '', returnAt: null } });
    expect(statusCardRequest('lunch', '', '11:00', now, undefined)).toEqual({ problem: expect.stringMatching(/later than now/) });
  });

  it('reads and shows the return time by the event clock, on a computer in any zone', () => {
    const now = new Date('2027-02-06T20:00:00.000Z');
    for (const [timeZone, returnAt] of [['America/Los_Angeles', '2027-02-06T21:30:00.000Z'], ['America/New_York', null], ['Asia/Tokyo', '2027-02-07T04:30:00.000Z']] as const) {
      const q = statusCardRequest('lunch', '', '13:30', now, timeZone);
      if (returnAt === null) expect(q).toHaveProperty('problem');
      else {
        expect(q).toEqual({ body: { kind: 'lunch', message: '', returnAt } });
        const s = withCard();
        s.alerts.statusCard!.returnAt = returnAt;
        const desk = { event: { ...blankEvent(), timeZone } } as unknown as DeskInfo;
        expect(renderToString(<DeskContext.Provider value={{ ...ctx, desk }}><EmergencyStrip state={s} onClear={() => {}} /></DeskContext.Provider>)).toMatch(/Back at (1:30|13:30)/);
      }
    }
  });
});

describe('the wizard', () => {
  it('says linked mode cannot read a field system in this beta', () => {
    expect(renderToString(<LinkedNotice />)).toContain('cannot read a field system');
  });

  it('offers only programs with a season pack, and keeps the one already chosen', () => {
    const programs = [{ programId: 'ftc' }, { programId: 'table' }, { programId: 'fictional' }];
    const packs = [{ programId: 'ftc' }];
    expect(offeredPrograms(programs, packs, '').map((p) => p.programId)).toEqual(['ftc']);
    expect(offeredPrograms(programs, packs, 'table').map((p) => p.programId)).toEqual(['ftc', 'table']);
  });
});
