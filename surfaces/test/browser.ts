/**
 * The audience display in a real browser, for layout tests: a small server
 * with the surfaces and a made-up public state, and the computer's own Chrome
 * or Edge with no window, driven over its debugging link. No core and no
 * internet. `findBrowser()` is null where there is no such browser.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';

const SURFACES = fileURLToPath(new URL('..', import.meta.url));
const TYPES: Record<string, string> = { html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', woff2: 'font/woff2', png: 'image/png' };

/** The browser to test in: CHROME_PATH, else Chrome or Edge where they install. */
export function findBrowser(): string | null {
  const { CHROME_PATH, ProgramFiles, LOCALAPPDATA } = process.env;
  const x86 = process.env['ProgramFiles(x86)'];
  const windows = [ProgramFiles, x86, LOCALAPPDATA].flatMap((d) => (d ? [join(d, 'Google/Chrome/Application/chrome.exe'), join(d, 'Microsoft/Edge/Application/msedge.exe')] : []));
  const others = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  return [CHROME_PATH, ...windows, ...others].find((p) => p && existsSync(p)) ?? null;
}

export interface Shown {
  state: unknown;
  season: unknown;
}

export interface Display {
  /** Opens the display on `shown` at a screen size, and waits until its fonts are in and it has drawn. */
  open(shown: Shown, size: { width: number; height: number }, query?: string): Promise<void>;
  /** Runs an expression in the page. */
  run<T>(expression: string): Promise<T>;
  screenshot(): Promise<Buffer>;
  close(): Promise<void>;
}

export async function startDisplay(browser: string): Promise<Display> {
  let shown: Shown = { state: null, season: null };
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const json = (body: unknown) => void res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    if (path === '/api/public-state') return json(shown.state);
    if (path === '/api/public-season') return json(shown.season);
    if (path === '/api/time') return json({ now: Date.now() });
    const file = join(SURFACES, path.replace(/^\/s\//, '').replace(/\/$/, '/index.html'));
    if (!path.startsWith('/s/') || path.includes('..') || !existsSync(file)) return void res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': TYPES[file.split('.').pop()!] ?? 'application/octet-stream' }).end(readFileSync(file));
  });
  const feed = new WebSocketServer({ server });
  feed.on('connection', (ws) => ws.send(JSON.stringify({ t: 'hello', stream: 'openarena:demo', lastSeq: 10, version: 'test', startedAt: 'now' })));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const profile = mkdtempSync(join(tmpdir(), 'openarena-browser-'));
  const args = ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--force-device-scale-factor=1', '--hide-scrollbars'];
  // A build machine on Linux has no sandbox to give, and this browser opens only the page above.
  if (process.platform === 'linux') args.push('--no-sandbox');
  const child = spawn(browser, [...args, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const exited = new Promise<void>((done) => child.once('exit', () => done()));
  const debug = await new Promise<string>((done, fail) => {
    let text = '';
    child.once('error', fail);
    child.once('exit', () => fail(new Error(`The browser closed: ${text}`)));
    child.stderr!.on('data', (d) => {
      text += String(d);
      const m = /listening on (ws:\S+)/.exec(text);
      if (m) done(m[1]!);
    });
  });
  const pages = (await (await fetch(`http://${new URL(debug).host}/json/list`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
  const link = new WebSocket(pages.find((p) => p.type === 'page')!.webSocketDebuggerUrl);
  await new Promise((done, fail) => link.once('open', done).once('error', fail));
  let last = 0;
  const waiting = new Map<number, { done: (v: any) => void; fail: (e: Error) => void }>();
  link.on('message', (raw) => {
    const msg = JSON.parse(String(raw));
    const w = waiting.get(msg.id);
    waiting.delete(msg.id);
    if (msg.error) w?.fail(new Error(msg.error.message));
    else w?.done(msg.result);
  });
  const send = (method: string, params: unknown = {}) =>
    new Promise<any>((done, fail) => {
      waiting.set((last += 1), { done, fail });
      link.send(JSON.stringify({ id: last, method, params }));
    });
  const run = async (expression: string) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };

  return {
    run,
    async open(next, size, query = '') {
      shown = next;
      await send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 1, mobile: false });
      await send('Page.navigate', { url: `${base}/s/display/?motion=none${query}` });
      await run(`new Promise((done, fail) => {
        const from = Date.now();
        const look = async () => {
          const arena = document.getElementById('arena');
          if (location.pathname === '/s/display/' && arena && !arena.classList.contains('fs-hidden')) {
            await document.fonts.ready;
            requestAnimationFrame(() => requestAnimationFrame(done));
          } else if (Date.now() - from > 10000) fail(new Error('The display never drew.'));
          else setTimeout(look, 20);
        };
        look();
      })`);
    },
    async screenshot() {
      return Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    },
    async close() {
      await send('Browser.close').catch(() => undefined);
      await exited;
      link.terminate();
      for (const ws of feed.clients) ws.terminate();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}
