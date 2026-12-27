import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { CORE_UNREACHABLE, STOP_ALL_WAITING, type SendResult } from '../src/stopKey.js';
import { sendStopAll } from '../src/stopSend.js';

let server: Server | null = null;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = null;
});

type Press = { id: string; at: number; copy: number };

/** A core that answers the n-th copy with this function, or leaves it open. */
async function core(answer: (n: number) => object | null): Promise<{ origin: string; got: Press[] }> {
  const got: Press[] = [];
  server = createServer((req, res) => {
    let text = '';
    req.on('data', (c) => (text += c));
    req.on('end', () => {
      got.push((JSON.parse(text) as { press: Press }).press);
      const a = answer(got.length);
      if (a) res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(a));
    });
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, got };
}
const deps = (origin: () => string | null, gone: () => boolean = () => false) => ({ origin, gone, now: () => 1000, id: () => 'press-1' });

describe('sending one press of the Stop All key', () => {
  it('sends it once when the core answers, and says nothing about waiting', async () => {
    const c = await core(() => ({ ok: true, stops: [] }));
    const waits: SendResult[] = [];
    expect((await sendStopAll('F13', deps(() => c.origin), (w) => waits.push(w))).ok).toBe(true);
    expect(waits).toEqual([]);
    expect(c.got).toEqual([{ id: 'press-1', at: 1000, copy: 1 }]);
  });

  it('sends another copy of the same press when there is no answer', async () => {
    const c = await core((n) => (n < 2 ? null : { ok: true, stops: [] }));
    const waits: SendResult[] = [];
    expect((await sendStopAll('F13', deps(() => c.origin), (w) => waits.push(w))).ok).toBe(true);
    expect(waits).toEqual([{ ok: false, says: STOP_ALL_WAITING }]);
    expect(c.got).toEqual([{ id: 'press-1', at: 1000, copy: 1 }, { id: 'press-1', at: 1000, copy: 2 }]);
  });

  it('leaves at most three copies open, the first one among them, so a browser has a connection for the next', { timeout: 20_000 }, async () => {
    const open = new Set<number>();
    let most = 0;
    let first = false;
    const c = await core((n) => {
      if (n < 6) return null;
      first = open.has(1);
      return { ok: true, stops: [] };
    });
    let n = 0;
    server!.prependListener('request', (_req, res) => {
      const mine = (n += 1);
      open.add(mine);
      res.once('close', () => open.delete(mine));
      setTimeout(() => (most = Math.max(most, open.size)), 200);
    });
    expect((await sendStopAll('F13', deps(() => c.origin), () => undefined)).ok).toBe(true);
    expect([most, first]).toEqual([3, true]);
  });

  it('sends from a browser that has no AbortSignal.any', async () => {
    const any = AbortSignal.any;
    (AbortSignal as { any?: unknown }).any = undefined;
    try {
      const c = await core((n) => (n < 2 ? null : { ok: true, stops: [] }));
      expect((await sendStopAll('F13', deps(() => c.origin), () => undefined)).ok).toBe(true);
      expect(c.got).toHaveLength(2);
    } finally {
      AbortSignal.any = any;
    }
  });

  it('keeps on while the core restarts on another port, and gives up only when it is gone', async () => {
    let origin: string | null = null;
    const waits: SendResult[] = [];
    const sent = sendStopAll('F13', deps(() => origin), (w) => waits.push(w));
    expect(waits).toHaveLength(1);
    origin = (await core(() => ({ ok: true, stops: [] }))).origin;
    expect((await sent).ok).toBe(true);
    expect(waits).toHaveLength(1);
    let gone = false;
    const lost = sendStopAll('F13', deps(() => 'http://127.0.0.1:9', () => gone), () => (gone = true));
    expect(await lost).toEqual({ ok: false, says: CORE_UNREACHABLE });
  });
});
