/** What the core does while a save is on its way, and after the disk refused it. */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { HeldEvent, disk, until, useHeldDisk } from './held-disk.js';

let giveBack: () => void;
let x: HeldEvent;
beforeAll(() => {
  giveBack = useHeldDisk();
});
afterAll(() => giveBack());
beforeEach(async () => {
  x = await new HeldEvent().setUp();
});
afterEach(() => x.end());

describe('a screen that was away while the log changed behind its last entry', () => {
  /** A real audience screen (surfaces/shared/client.js). While `away`, it cannot connect. It goes on after its test, so the page it is in does too. */
  async function screen() {
    const s = { state: null as any, status: '', away: false, sockets: [] as WebSocket[] };
    const realFetch = fetch;
    vi.stubGlobal('location', { protocol: 'http:', host: `127.0.0.1:${x.core.port}`, pathname: '/s/display', search: '' });
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => realFetch(url.startsWith('/') ? `${x.base}${url}` : url, init));
    vi.stubGlobal('WebSocket', class extends WebSocket {
      constructor(url: string) {
        super(s.away ? 'ws://127.0.0.1:1/' : url);
        this.on('error', () => undefined);
        s.sockets.push(this);
      }
    });
    const { connect } = (await import(/* @vite-ignore */ '../../../surfaces/shared/client.js' as string)) as { connect: (o: object) => void };
    connect({ onState: (state: unknown) => (s.state = state), onUrgent: (change: (state: unknown) => unknown) => s.state && (s.state = change(s.state)), onStatus: (status: string) => (s.status = status) });
    await until(() => s.state);
    return s;
  }

  it('takes down a cleared banner whose number the clear got, after a refused save moved it', async () => {
    const tv = await screen();
    disk.hold = true;
    x.log('desk.config.changed', { section: 'refused', byRole: 'desk' }, 'private');
    await x.ok('/api/emergency/raise', { kind: 'evacuate', message: 'Leave now.', confirm: true });
    await until(() => tv.state.alerts.emergency);
    const { lastSeq } = tv.state.meta;
    disk.refuse = (text) => text.includes('"refused"');
    disk.release();
    await x.core.saved().catch(() => undefined);
    await until(() => x.core.log.held.length === 0);
    disk.refuse = null;
    await x.ok('/api/emergency/clear', { confirm: true });
    expect(x.core.state().meta.lastSeq).toBe(lastSeq);
    await until(() => tv.state.alerts.emergency === null, 8000);
  });

  it('gets an event that was saved late, behind a stop it already had', async () => {
    const matchKey = await x.practice();
    const tv = await screen();
    await until(() => tv.state.matches.byKey[matchKey]?.state === 'running');
    disk.hold = true;
    x.log('match.scheduled', { matchKey: 'qm9', level: 'qualification', number: 9, fieldId: '1', scheduledStart: '2027-02-06T09:00:00.000-08:00', sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99902'] }] });
    await x.ok('/api/robot/stop-all');
    await until(() => tv.state.matches.byKey[matchKey].state === 'aborted');
    tv.away = true;
    for (const link of tv.sockets) link.terminate();
    await until(() => tv.status === 'reconnecting');
    disk.release();
    await x.core.saved();
    expect(tv.state.matches.byKey.qm9).toBeUndefined();
    tv.away = false;
    await until(() => tv.state.matches.byKey.qm9, 8000);
  });

  it('is told by hello, and so is a page from before that counter', async () => {
    const hello = () =>
      new Promise<any>((done) => {
        const ws = new WebSocket(`${x.base.replace('http', 'ws')}/ws?surface=display`);
        ws.once('message', (raw) => {
          ws.terminate();
          done(JSON.parse(String(raw)));
        });
      });
    const before = await hello();
    disk.hold = true;
    x.log('desk.config.changed', { section: 'late', byRole: 'desk' }, 'private');
    await x.ok('/api/emergency/raise', { kind: 'evacuate', message: 'Leave now.', confirm: true });
    disk.release();
    await x.core.saved();
    const after = await hello();
    expect([before.rewrites, after.rewrites]).toEqual([0, 1]);
    expect(after.startedAt).not.toBe(before.startedAt);
  });
});
