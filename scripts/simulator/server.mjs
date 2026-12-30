// The control page, the wall, and a door to the core for each device.
//
// The core lets no other page put its screens in a frame, and all screens at
// one address share one sign-in. So each device of the crew gets an address of
// its own, such as score-red.localhost, that passes everything on to the
// simulation's core with that device's sign-in. Only this computer can reach
// any of it, and it only ever leads to the simulated event.

import { createServer, request } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PAGE = fileURLToPath(new URL('./page/', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const PAGES = { '/': 'control.html', '/wall': 'wall.html', '/control.js': 'control.js', '/wall.js': 'wall.js', '/sim.css': 'sim.css', '/shared.js': 'shared.js' };
const MAX_BODY = 4096;

/**
 * @param {{ corePort: number, brandDir: string, devices: () => Record<string, { cookie(): string }>, view: () => object, act: (action: string, value: unknown) => Promise<string | null> }} deps
 */
export function createControl({ corePort, brandDir, devices, view, act }) {
  const server = createServer((req, res) => {
    const text = (status, body, type = 'text/plain; charset=utf-8') => void res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(body);
    const json = (status, body) => text(status, JSON.stringify(body), TYPES['.json']);
    const host = hostOf(req);
    // A page elsewhere that points its own name at this computer gets nothing.
    if (!host) return text(403, 'Open this page with the address the simulator printed.\n');
    if (host.device) return pass(req, res, host.device);

    const path = new URL(req.url ?? '/', 'http://sim.invalid').pathname;
    if (req.method === 'POST' && path === '/sim/do') return void answer(req, json);
    if (req.method !== 'GET' && req.method !== 'HEAD') return text(405, 'There is nothing like that here.\n');
    if (path === '/sim/state') return json(200, view());
    if (PAGES[path]) return file(join(PAGE, PAGES[path]));
    if (path.startsWith('/brand/')) {
      const wanted = normalize(join(brandDir, decodeURIComponent(path.slice(7))));
      if (wanted.startsWith(brandDir + sep) && existsSync(wanted) && extname(wanted)) return file(wanted);
    }
    return text(404, 'There is nothing at this address.\n');

    function file(name) {
      res.setHeader('content-security-policy', `default-src 'self'; frame-src http://*.localhost:${port()}; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'`);
      text(200, readFileSync(name), TYPES[extname(name)] ?? 'application/octet-stream');
    }
  });

  const port = () => server.address()?.port;

  /** Which door a request came through: the control page, a device, or none. */
  function hostOf(req) {
    const m = /^([a-z0-9.-]+):(\d+)$/i.exec(req.headers.host ?? '');
    if (!m || Number(m[2]) !== port()) return null;
    const name = m[1].toLowerCase();
    if (name === '127.0.0.1' || name === 'localhost') return { device: null };
    const device = name.endsWith('.localhost') ? devices()[name.slice(0, -'.localhost'.length)] : undefined;
    return device ? { device } : null;
  }

  async function answer(req, json) {
    // Only the control page itself may press its buttons.
    if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return json(403, { ok: false, says: 'Use the control page of the simulator.' });
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(415, { ok: false, says: 'Send JSON.' });
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > MAX_BODY) return json(413, { ok: false, says: 'That is too long.' });
    }
    try {
      const { action, value } = JSON.parse(body);
      const problem = await act(String(action), value);
      json(problem ? 409 : 200, problem ? { ok: false, says: problem } : { ok: true });
    } catch (err) {
      json(400, { ok: false, says: err instanceof Error ? err.message : String(err) });
    }
  }

  /** The request as the device itself would send it to the core. */
  function onward(req, device) {
    const headers = { ...req.headers, host: `127.0.0.1:${corePort}` };
    const cookie = device.cookie();
    if (cookie) headers.cookie = cookie;
    else delete headers.cookie;
    // The page's own site becomes the core's own site. Any other site stays as it is, and the core refuses it.
    if (headers.origin === `http://${req.headers.host}`) headers.origin = `http://127.0.0.1:${corePort}`;
    return { host: '127.0.0.1', port: corePort, method: req.method, path: req.url, headers };
  }

  function pass(req, res, device) {
    const out = request(onward(req, device), (back) => {
      const headers = { ...back.headers };
      // The crew's device keeps its own sign-in.
      delete headers['set-cookie'];
      if (headers['content-security-policy']) headers['content-security-policy'] = String(headers['content-security-policy']).replace(/frame-ancestors( 'self')?[^;]*/, `frame-ancestors$1 http://127.0.0.1:${port()} http://localhost:${port()}`);
      res.writeHead(back.statusCode ?? 502, headers);
      back.pipe(res);
      back.on('error', () => res.destroy());
    });
    out.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('The core of the simulation does not answer.\n');
    });
    res.on('close', () => out.destroy());
    req.pipe(out);
  }

  // The live feed of a screen.
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => undefined);
    const host = hostOf(req);
    if (!host?.device) return void socket.destroy();
    const out = request(onward(req, host.device));
    out.on('error', () => socket.destroy());
    out.on('response', () => socket.destroy());
    out.on('upgrade', (back, link, first) => {
      link.on('error', () => socket.destroy());
      const lines = [];
      for (let i = 0; i < back.rawHeaders.length; i += 2) lines.push(`${back.rawHeaders[i]}: ${back.rawHeaders[i + 1]}`);
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.join('\r\n')}\r\n\r\n`);
      if (first.length) socket.write(first);
      if (head.length) link.write(head);
      link.pipe(socket);
      socket.pipe(link);
      socket.on('close', () => link.destroy());
      link.on('close', () => socket.destroy());
    });
    out.end();
  });

  return server;
}
