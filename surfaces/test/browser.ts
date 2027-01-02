/**
 * The audience, pit, and timer pages in a real browser, for layout tests: a small server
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
import type { Duplex } from 'node:stream';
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
  /** Feed events the core sends once the page is linked, such as a stop. */
  events?: Array<{ type: string; at: string; data: Record<string, unknown> }>;
  /** What the core answers to a tablet. Null: the link is down. */
  api?(path: string, body: any): { status: number; body: unknown } | null;
  /** The core's time, in ms; else this computer's. */
  now?(): number;
  /** Files that do not arrive now. */
  loses?(path: string): boolean;
  /** Files whose request gets no answer now, and no error; a number is how many ms the answer takes. */
  holds?(path: string): boolean | number;
  /** True: a page's link gets no answer, as in a browser that stopped opening links. Its requests are answered. */
  noLink?: boolean;
  /** Scripts that arrive and fail while they are first read. */
  breaks?(path: string): boolean;
}

/** The pages by their folder: three with no operator, and the tablets. */
export type Page = 'display' | 'pit' | 'timer' | 'ref' | 'score';
type Size = { width: number; height: number };

export interface Display {
  /** Opens a page on `shown` at a screen size, and waits until its fonts are in and it has drawn. */
  open(shown: Shown, size: Size, query?: string, page?: Page): Promise<void>;
  /** Opens a page of a real core as the device with these cookies, and waits until `ready` is true in it. */
  visit(url: string, size: Size, ready: string, cookies: ReadonlyMap<string, string>): Promise<void>;
  /** The cookies the page has now. */
  cookies(): Promise<Map<string, string>>;
  /** Opens a page made of this HTML. */
  openHtml(html: string, size: Size): Promise<void>;
  /** Changes the screen size of the open page. */
  resize(size: Size): Promise<void>;
  /** Cuts the page's link to the core, and waits for its Reconnecting band. */
  drop(): Promise<void>;
  /** Presses the middle of an element with the mouse, as a person does. */
  press(selector: string): Promise<void>;
  /** A tap of a finger at this point of the page. */
  tap(x: number, y: number): Promise<void>;
  /** Fingers on the glass, each with its own id: the ones that are down now, and for `touchEnd` the ones that lift, or none for all of them. */
  touch(type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', fingers: Array<{ x: number; y: number; id: number }>): Promise<void>;
  /** A tap of a pen at this point of the page. */
  pen(x: number, y: number): Promise<void>;
  /** Presses Enter on what has the focus. `again`: how many times the key repeats while it is held. */
  enter(again?: number): Promise<void>;
  /** Loads the open page again, and waits until `ready` is true in it. */
  reload(ready: string): Promise<void>;
  /** Runs an expression in the page. */
  run<T>(expression: string): Promise<T>;
  /** Real presses of the mouse at a place, one after the other as fast as a hand can. */
  mouse(x: number, y: number, presses: number): Promise<void>;
  screenshot(): Promise<Buffer>;
  close(): Promise<void>;
}

export async function startDisplay(browser: string): Promise<Display> {
  let shown: Shown = { state: null, season: null };
  let html = '';
  let cut = false;
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const json = (body: unknown) => void res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    if (path === '/api/public-state') return shown.holds?.(path) === true ? undefined : json(shown.state);
    if (path === '/api/public-season') return shown.holds?.(path) === true ? undefined : shown.loses?.(path) ? void req.socket.destroy() : json(shown.season);
    if (path === '/api/time') return json({ now: shown.now?.() ?? Date.now() });
    if (path.startsWith('/api/') && shown.api) {
      let text = '';
      req.on('data', (d) => (text += String(d)));
      req.on('end', () => {
        const a = shown.api!(req.url!, text ? JSON.parse(text) : null);
        if (!a) return void req.socket.destroy();
        res.writeHead(a.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(a.body));
      });
      return;
    }
    if (path === '/html') return void res.writeHead(200, { 'Content-Type': TYPES.html! }).end(html);
    if (shown.loses?.(path)) return void req.socket.destroy();
    const held = shown.holds?.(path);
    if (held === true) return;
    if (shown.breaks?.(path)) return void res.writeHead(200, { 'Content-Type': TYPES.js! }).end("throw new TypeError('This script is broken')");
    const file = join(SURFACES, path.replace(/^\/s\//, '').replace(/\/$/, '/index.html'));
    if (!path.startsWith('/s/') || path.includes('..') || !existsSync(file)) return void res.writeHead(404).end();
    const send = () => void res.writeHead(200, { 'Content-Type': TYPES[file.split('.').pop()!] ?? 'application/octet-stream' }).end(readFileSync(file));
    if (held) setTimeout(send, held);
    else send();
  });
  const feed = new WebSocketServer({ noServer: true });
  const unanswered = new Set<Duplex>();
  server.on('upgrade', (req, socket, head) => {
    if (!shown.noLink) return feed.handleUpgrade(req, socket, head, (ws) => feed.emit('connection', ws));
    unanswered.add(socket);
    socket.on('error', () => undefined).once('close', () => unanswered.delete(socket));
  });
  feed.on('connection', (ws) => {
    if (cut) return ws.terminate();
    const { events = [] } = shown;
    ws.once('message', () => events.forEach((e, i) => ws.send(JSON.stringify({ t: 'event', event: { ...e, stream: 'openarena:demo', seq: 11 + i } }))));
    ws.send(JSON.stringify({ t: 'hello', stream: 'openarena:demo', lastSeq: 10, version: 'test', startedAt: 'now' }));
  });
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

  // Ten in the morning wherever this runs, so every start time has a two-digit hour.
  const hours = ((34 - new Date().getUTCHours()) % 24 + 12) % 24 - 12;
  await send('Emulation.setTimezoneOverride', { timezoneId: `Etc/GMT${hours > 0 ? '-' : '+'}${Math.abs(hours)}` });
  // A page that goes away in the middle of connecting can stop Chrome from opening any link to this address again.
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const links = [];
    const Link = WebSocket;
    let leaving = false;
    window.WebSocket = class extends Link { constructor(...a) { if (leaving) throw new Error('The page is leaving'); super(...a); links.push(this); } };
    window.leaves = async () => { leaving = true; for (const from = Date.now(); Date.now() - from < 5000 && links.some((l) => l.readyState === 0); ) await new Promise((done) => setTimeout(done, 5)); };
  })()` });
  /** Ends the open page once it is not connecting. */
  const leave = async () => {
    for (const s of unanswered) s.destroy();
    await run('window.leaves?.()').catch(() => undefined);
    await send('Page.navigate', { url: 'about:blank' });
    await until("location.href === 'about:blank'");
  };
  const setSize = (size: Size) => send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 1, mobile: false });
  /** Waits until an expression is true in the page, its fonts are in, and it has drawn. */
  const until = (ready: string) =>
    run(`new Promise((done, fail) => {
      const from = Date.now();
      const look = async () => {
        if (${ready}) {
          await document.fonts.ready;
          requestAnimationFrame(() => requestAnimationFrame(done));
        } else if (Date.now() - from > 25000) fail(new Error('The page never drew: ' + location.href + ' ' + document.body?.innerText + ' ' + document.readyState + ' ' + performance.getEntriesByType('resource').map((r) => r.name.replace(location.origin, '') + ' ' + Math.round(r.startTime) + '+' + Math.round(r.duration)).join(', ')));
        else setTimeout(look, 20);
      };
      look();
    })`);

  return {
    run,
    async open(next, size, query = '', page = 'display') {
      // The page before goes first: on the answers of the next desk it could move on by itself.
      // A tablet sends and keeps its last taps when it goes, and they belong to the desk before.
      await run('window.fetch = () => new Promise(() => undefined); Storage.prototype.setItem = () => undefined; true');
      await leave();
      shown = next;
      cut = false;
      await setSize(size);
      await send('Page.navigate', { url: `${base}/s/${page}/?motion=none${query}` });
      const ready = page === 'ref' || page === 'score' ? '.stage .tb, .fs-work .totals, .fs-work .sc-match, .fs-work .empty-sub, .fs-signin' : '.arena, #selection';
      await until(`location.pathname === '/s/${page}/' && (location.search.includes('over=video') ? document.getElementById('standby')?.classList.contains('fs-hidden') : [...document.querySelectorAll('${ready}')].some((el) => !el.classList.contains('fs-hidden')))`);
    },
    async visit(url, size, ready, cookies) {
      await leave();
      // The core's own certificate, which this browser was never set up for.
      if (url.startsWith('https:')) await send('Security.setIgnoreCertificateErrors', { ignore: true });
      await send('Network.clearBrowserCookies');
      if (cookies.size > 0) await send('Network.setCookies', { cookies: [...cookies].map(([name, value]) => ({ name, value, url: new URL(url).origin })) });
      await setSize(size);
      await send('Page.navigate', { url });
      // A page may go to another one first, which ends whatever runs in it.
      // The same 25 seconds as above: the first page of a busy build machine can take more than ten.
      for (let left = 250; !(await run(`Boolean(${ready})`).catch(() => false)); left -= 1) {
        if (left === 0) throw new Error(`The page never drew: ${await run("location.href + ' ' + document.readyState + ' ' + document.body?.innerText")}`);
        await new Promise((done) => setTimeout(done, 100));
      }
      await run('document.fonts.ready.then(() => true)');
    },
    async cookies() {
      return new Map((await send('Network.getCookies')).cookies.map((c: { name: string; value: string }) => [c.name, c.value]));
    },
    async openHtml(next, size) {
      html = next;
      await setSize(size);
      await send('Page.navigate', { url: `${base}/html` });
      await until("location.pathname === '/html' && document.readyState === 'complete'");
    },
    async resize(size) {
      await setSize(size);
      await until(`innerWidth === ${size.width}`);
    },
    async drop() {
      cut = true;
      for (const ws of feed.clients) ws.terminate();
      await until("!document.getElementById('reconnect').classList.contains('fs-hidden')");
    },
    async press(selector) {
      const at = await run(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
    },
    async tap(x, y) {
      // Both at once: a finger does not wait for a busy page before it lifts.
      await Promise.all(['mousePressed', 'mouseReleased'].map((type) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })));
    },
    async touch(type, touchPoints) {
      await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await send('Input.dispatchTouchEvent', { type, touchPoints });
    },
    async pen(x, y) {
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, pointerType: 'pen' });
    },
    async enter(again = 0) {
      const key = (type: string, autoRepeat = false) => send('Input.dispatchKeyEvent', { type, autoRepeat, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      await key('keyDown');
      for (let i = 0; i < again; i += 1) {
        await new Promise((done) => setTimeout(done, 33));
        await key('keyDown', true);
      }
      await key('keyUp');
    },
    async reload(ready) {
      await run('window.old = true');
      await send('Page.reload');
      // Longer than a page waits for a script that gets no answer (load-again.js).
      for (let left = 300; !(await run(`!window.old && Boolean(${ready})`).catch(() => false)); left -= 1) {
        if (left === 0) throw new Error(`The page never drew: ${await run("location.href + ' ' + document.readyState + ' ' + document.body?.innerText")}`);
        await new Promise((done) => setTimeout(done, 100));
      }
    },
    async mouse(x, y, presses) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      for (let n = 1; n <= presses; n += 1) {
        const at = { x, y, button: 'left', clickCount: n };
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at });
        if (n < presses) await new Promise((done) => setTimeout(done, 90));
      }
    },
    async screenshot() {
      return Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    },
    async close() {
      // On a busy computer the browser can take minutes to answer, or to go by itself.
      // Its own helpers hold its folder, so on Windows they go with it.
      const slow = setTimeout(() => (process.platform === 'win32' ? spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' }) : child.kill('SIGKILL')), 5000);
      send('Browser.close').catch(() => undefined);
      await exited;
      clearTimeout(slow);
      link.terminate();
      for (const ws of feed.clients) ws.terminate();
      for (const s of unanswered) s.destroy();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
      rmSync(profile, { recursive: true, force: true, maxRetries: 25, retryDelay: 200 });
    },
  };
}
