/** A press whose answer never comes: the button comes back, and the page says that nobody knows whether it worked. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { post as deskPost } from '../src/desk.js';
import { post as actionPost } from '../src/pages/allinone/client.js';

let sent: string[] = [];
/** Null: the answer never comes. Else it starts, and breaks off. */
let starts: number | null = null;
beforeEach(() => {
  sent = [];
  starts = null;
  vi.useFakeTimers();
  vi.stubGlobal('fetch', async (path: string, { signal }: { signal: AbortSignal }) => {
    sent.push(path);
    const never = () => new Promise<never>((_, fail) => signal.addEventListener('abort', () => fail(new DOMException('Ended', 'AbortError'))));
    return starts === null ? never() : { ok: true, status: starts, json: never };
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** What a page has after this long, or null while it waits. */
const after = async (press: Promise<{ ok: boolean; says?: string }>, ms: number) => {
  let got: { ok: boolean; says?: string } | null = null;
  void press.then((r) => (got = r));
  await vi.advanceTimersByTimeAsync(ms);
  return got as { ok: boolean; says?: string } | null;
};

for (const [name, post] of [['the event desk', deskPost], ['the field desk', actionPost]] as const) {
  it(`${name} gives the button back after 10 s, and sends nothing again`, async () => {
    const press = post('/api/match/start', {});
    expect(await after(press, 9000)).toBeNull();
    const r = await after(press, 1500);
    expect(r).toMatchObject({ ok: false, status: 0 });
    expect(r!.says).toContain('It is not known whether this worked. Look at the match first');
    expect((await after(post('/api/emergency/clear', {}), 10_500))!.says).toContain('Look at what the page shows first');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sent).toEqual(['/api/match/start', '/api/emergency/clear']);
  });

  it(`${name} takes an answer that broke off for no answer`, async () => {
    starts = 200;
    expect(await after(post('/api/match/load', {}), 10_500)).toMatchObject({ ok: false, status: 0 });
  });

  it(`${name} waits while a PIN or a code waits for its turn`, async () => {
    // The core keeps it up to 50 s, and then writes a backup.
    for (const [path, typed] of [['head-referee/claim', { pin: '4711' }], ['correction', { pin: '4711' }], ['agree/yes', { adminCode: 'x' }], ['crew/pin', { code: 'x' }], ['session', { role: 'admin', code: 'x' }]] as const) {
      const press = post(`/api/${path}`, typed);
      expect(await after(press, 61_000), path).toBeNull();
      expect(await after(press, 5000), path).toMatchObject({ ok: false, status: 0 });
    }
  });

  it(`${name} waits for what may take long`, async () => {
    for (const path of ['schedule/generate', 'schedule/fit', 'schedule/edit', 'day/schedule', 'backup/now', 'backup/restore', 'export/write', 'events/open']) {
      const press = post(`/api/${path}`, {});
      expect(await after(press, 290_000), path).toBeNull();
      const r = await after(press, 11_000);
      expect(r, path).toMatchObject({ ok: false, status: 0 });
      expect(r!.says, path).toContain('It is not known whether this worked.');
    }
    // The core answers these at once.
    for (const path of ['update/check', 'core/restart']) expect(await after(post(`/api/${path}`, {}), 10_500), path).toMatchObject({ ok: false, status: 0 });
    expect(sent).toHaveLength(10);
    // The core itself gives the backup of a result 10 s.
    const commit = post('/api/review/commit', {});
    expect(await after(commit, 14_000)).toBeNull();
    expect(await after(commit, 1500)).toMatchObject({ ok: false, status: 0 });
  });
}