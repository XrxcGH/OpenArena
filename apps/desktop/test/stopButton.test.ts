import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SAID_MS, StopButton, restartWords } from '../src/stopButton.js';
import { SEND_TIMEOUT_MS } from '../src/stopLoop.js';

const sent: Array<{ via?: string; press: { id: string; at: number; copy: number } }> = [];
let up = false;
let gone = false;
let standby = true;
const said: string[] = [];
let changes = 0;
let button: StopButton;

beforeEach(() => {
  sent.length = said.length = 0;
  changes = 0;
  up = gone = false;
  standby = true;
  vi.useFakeTimers();
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    if (!up) throw new TypeError('fetch failed');
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, stops: [] }));
  });
  button = new StopButton({ origin: () => 'http://127.0.0.1:1', gone: () => gone, say: (r, wait) => void said.push(`${wait}: ${r.says}`), changed: () => void changes++, standby: () => standby });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const press = { id: 'p1', at: 1000 };
const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('the Stop All button in the desktop app', () => {
  it('leaves a press to the page when the page gets its answer', async () => {
    up = true;
    void button.press(press);
    button.done('p1');
    await later(10_000);
    expect(sent).toEqual([]);
    expect(said).toEqual([]);
  });

  it('goes on with the same press when the page is gone, says so, and tells the end', async () => {
    void button.press(press);
    await later(SEND_TIMEOUT_MS);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('waiting: OpenArena does not answer yet');
    expect(button.standby('The core restarts.', 'Wait.')).toEqual({ title: 'Stop All is not confirmed. Stop the robots by hand now.', body: 'OpenArena keeps sending this Stop All and says when it is done. The core restarts. Wait.' });
    expect(button.news()).toEqual({ waiting: true, said: null });
    up = true;
    await later(1000);
    expect(sent.at(-1)!.press).toMatchObject({ id: 'p1', at: 1000 });
    expect(sent.at(-1)!.press.copy).toBeGreaterThan(1);
    expect(sent.at(-1)!.via).toBeUndefined();
    expect(said[1]).toContain('over: Stop All sent from the button.');
    expect(button.news()).toMatchObject({ waiting: false, said: { id: 'p1', ok: true } });
    expect(button.standby('A', 'B')).toEqual({ title: 'A', body: 'B' });
    expect(changes).toBe(2);
  });

  it('gives its answer to a page that loads soon after, and not to one that loads during a later match', async () => {
    void button.press(press);
    await later(SEND_TIMEOUT_MS);
    up = true;
    await later(1000);
    button.pageLoaded();
    expect(button.news().said).toMatchObject({ id: 'p1', ok: true });
    await later(SAID_MS);
    expect(button.news()).toEqual({ waiting: false, said: null });
    void button.press({ id: 'p2', at: 2000 });
    up = false;
    await later(SEND_TIMEOUT_MS);
    expect(button.news()).toEqual({ waiting: true, said: null });
    up = true;
    await later(1000);
    expect(button.news().said).toMatchObject({ id: 'p2' });
  });

  it('keeps a press that failed for good on the standby page', async () => {
    void button.press(press);
    await later(SEND_TIMEOUT_MS);
    gone = true;
    await later(1000);
    expect(button.standby('A', 'B').title).toBe('Stop All did not work. Stop the robots by hand now.');
    button.pageLoaded();
    expect(button.standby('A', 'B').title).toBe('A');
  });

  it('takes nothing that is not a press', async () => {
    for (const p of [null, {}, { id: 1, at: 2 }, { id: 'x' }]) await button.press(p);
    await later(5000);
    expect(said).toEqual([]);
  });

  it('says on the restart page which match ran', () => {
    expect(restartWords([])).toContain('No match was running');
    expect(restartWords(['Qualification 1'])).toContain('Qualification 1 was running, and the match clock goes on.');
    expect(restartWords(['A', 'B', 'C'])).toContain('A, B, and C were running');
  });
});
