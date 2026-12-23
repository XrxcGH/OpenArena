/**
 * The LAN server: static surfaces, the operator UI, a small JSON API, and a
 * WebSocket feed of public events. No third-party loads; a strict CSP on
 * every page.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { formatAt, type AnyEnvelope } from '@openarena/event-log';
import { computeSideScores, publicPlayoffs, says, type MatchResult, type OpenArenaState, type Role, type ScreenKind, type ScreenSeen } from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import type { EventBus } from './bus.js';
import { listInterfaces } from './net.js';
import { isLoopback, matchRoute } from './routes.js';
import { contentType, readStatic, resolveInside } from './static.js';
import type { PublicSeason } from './season.js';

/** Who sent a request, as the server resolved it from the session cookie and the socket. */
export interface RequestActor {
  roles: Role[];
  /** The log's role: the session's highest role, or `loopback`. */
  label: string;
  device?: string;
}

/** The robot-control service as the server sees it (see robot.ts). */
export interface RobotApi {
  view(): unknown;
  act(
    action: string,
    body: Record<string, unknown>,
    actor: RequestActor,
  ): Promise<{ ok: true; view: unknown; stops?: unknown } | { ok: false; status: number; says: string; signIn?: string }>;
}

const MAX_POST_BYTES = 16 * 1024;

/** How often the core sends each live feed socket a small message and a ping. Pages cannot see a ping, so they watch for the message. */
const BEAT_MS = 1000;
/**
 * A socket that leaves this many pings in a row unanswered is ended and leaves the screens count. It counts pings, not
 * time, so a core that was busy never blames the screens. A browser answers a ping on its own, even in a background tab.
 */
const MISSED_BEATS = 5;

export interface ServerDeps {
  version: string;
  surfacesDir: string | null;
  uiDir: string | null;
  bus: EventBus;
  getState: () => OpenArenaState;
  /** The last live score per open match (side totals only). Absent: screens get no live score in public state. */
  getLive?: () => Record<string, Array<{ id: string; score: number }>>;
  getStream: () => string;
  /** When this core started: screens reload when it changes, since a new core may serve another event's log under the same stream. */
  startedAt?: string;
  /** The public part of the season. Absent: screens count the clock up and use side ids as labels. */
  getSeason?: () => PublicSeason;
  /** The event's scoring pack, so public results carry points by period. Absent or null: results have no parts. */
  getPack?: () => SeasonPack | null;
  now?: () => Date;
  /** Serve HTTPS with this certificate (LAN endpoints); plain HTTP when absent (this computer). */
  tls?: { cert: string; key: string };
  /** POST and desk routes (apps/core/src/desk/api.ts). */
  api?: { handles(method: string, path: string): boolean; handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> };
  /** Counts live feed sockets, for the Screens count on the status bar. */
  clients?: Set<object>;
  /** Each live feed socket's surface, for the ready check. */
  screens?: Map<object, ScreenSeen>;
  /** Experimental robot control (see robot.ts). Absent: the robot routes say it is not part of this build. */
  robot?: RobotApi;
  /** Resolves who sent a request (the session cookie); robot actions log this role, never one from the body. */
  actorOf?: (req: IncomingMessage) => RequestActor;
}

const SCREEN_KINDS: readonly ScreenKind[] = ['display', 'timer', 'pit', 'testcard', 'score', 'ref', 'front'];
const SCREEN_PARAM = /^[A-Za-z0-9_-]{1,24}$/;

/** Which surface opened a live feed socket, from its ?surface=, ?station= and ?field= query. Anything unknown is 'other' or null. */
export function screenFrom(url: URL, address: string | undefined, at: Date): ScreenSeen {
  const surface = url.searchParams.get('surface') ?? '';
  const param = (k: string) => {
    const v = url.searchParams.get(k);
    return v !== null && SCREEN_PARAM.test(v) ? v : null;
  };
  return {
    kind: (SCREEN_KINDS as readonly string[]).includes(surface) ? (surface as ScreenKind) : 'other',
    station: param('station'),
    field: param('field'),
    address: (address ?? '').replace(/^::ffff:/, ''),
    since: formatAt(at),
  };
}

export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "media-src 'self'",
  "connect-src 'self' ws: wss:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * The audience display may sit in a frame on this core's own pages (the desk's
 * projector preview), and nowhere else. Every other page frames nowhere.
 */
export const CSP_FRAMEABLE = CSP.replace("frame-ancestors 'none'", "frame-ancestors 'self'");

/** Whether a path is a page the desk may frame: the audience display only. */
export function frameableByDesk(path: string): boolean {
  return path === '/s/display/' || path === '/s/display/index.html';
}

function securityHeaders(res: ServerResponse): void {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function sendText(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`${text}\n`);
}

function sendFile(res: ServerResponse, file: string): void {
  res.writeHead(200, { 'Content-Type': contentType(file), 'Cache-Control': 'no-cache' });
  res.end(readStatic(file));
}

/**
 * Team names for screens, by team number: the registered name, else the
 * short name. Read from a `teams` slice when one exists, as either
 * `{ byNumber: Record<number, Team> }` or `Record<number, Team>`. Names only:
 * never notes, places, or pronunciations.
 */
export function publicTeams(state: OpenArenaState): Record<string, string> {
  const slice = (state as unknown as { teams?: unknown }).teams;
  if (!slice || typeof slice !== 'object') return {};
  const byNumber = 'byNumber' in slice && slice.byNumber && typeof slice.byNumber === 'object' ? (slice.byNumber as Record<string, unknown>) : (slice as Record<string, unknown>);
  const out: Record<string, string> = {};
  for (const [number, team] of Object.entries(byNumber)) {
    if (!team || typeof team !== 'object') continue;
    const t = team as { displayName?: unknown; shortName?: unknown };
    const name = typeof t.displayName === 'string' && t.displayName ? t.displayName : typeof t.shortName === 'string' ? t.shortName : '';
    if (name) out[number] = name;
  }
  return out;
}

/**
 * Committed results with each side's points by part (each period, then
 * penalty), worked out from the committed breakdown with the event's pack.
 * Totals only, as screens show them: never a station, a tablet, or a value.
 * A result with no breakdown (copied from a field system) gets no parts.
 */
export function publicResults(results: Record<string, MatchResult>, pack: SeasonPack | null | undefined): Record<string, MatchResult> {
  if (!pack) return results;
  const out: Record<string, MatchResult> = {};
  for (const [k, r] of Object.entries(results)) {
    if (Object.keys(r.breakdown?.sides ?? {}).length === 0) {
      out[k] = r;
      continue;
    }
    const scores = computeSideScores(pack, r.sides.map((s) => s.id), r.breakdown);
    out[k] = { ...r, sides: r.sides.map((s) => (scores[s.id] ? { ...s, parts: scores[s.id]!.parts } : s)) };
  }
  return out;
}

/** State a viewer may see: no scorer entries, corrections, or robot state. Live scores are side totals of open matches only. */
export function publicState(state: OpenArenaState, live: Record<string, Array<{ id: string; score: number }>> = {}, pack: SeasonPack | null = null) {
  const settings = state.event.settings;
  const openLive: Record<string, Array<{ id: string; score: number }>> = {};
  for (const [k, sides] of Object.entries(live)) {
    const s = state.matches.byKey[k]?.state;
    if (s === 'running' || s === 'scoring' || s === 'underReview') openLive[k] = sides.map((x) => ({ id: x.id, score: x.score }));
  }
  return {
    meta: { stream: state.meta.stream, lastSeq: state.meta.lastSeq, eventKey: state.meta.eventKey, program: state.meta.program },
    mode: state.mode,
    matches: state.matches,
    results: publicResults(state.scoring.results, pack),
    rankings: state.rankings,
    alerts: state.alerts,
    event: state.event.settings
      ? { name: state.event.settings.name, shortName: state.event.settings.shortName, programId: state.event.settings.programId, seasonPackId: state.event.settings.seasonPackId, fields: state.event.settings.fields }
      : null,
    // Team numbers and team names only.
    teams: publicTeams(state),
    // Screen settings the host chose. The software credit is on unless the host turned it off; the event theme is Iris unless the host picked Graphite.
    display: { credit: settings?.groundworkCredit !== false, theme: settings?.eventTheme === 'graphite' ? ('graphite' as const) : ('iris' as const) },
    live: openLive,
    // Alliances and the bracket: alliance and team numbers only.
    playoffs: publicPlayoffs(state),
  };
}

/**
 * A public event as viewers get it. A correction's reason, and a send back's,
 * are the reviewer's own words and may name a person, so they stay in the log
 * and off the feed. The scorer tablets get a send back's reason from their own route.
 */
export function forViewers(e: AnyEnvelope): AnyEnvelope {
  if (e.type !== 'score.corrected' && e.type !== 'score.review.decided') return e;
  if (!('reason' in (e.data as object))) return e;
  const { reason: _reason, ...data } = e.data as unknown as Record<string, unknown>;
  return { ...e, data } as unknown as AnyEnvelope;
}

/** Public events after `afterSeq`. Resume points count every event in the stream, public or not. */
function feed(bus: EventBus, stream: string, afterSeq: number): { ok: true; events: AnyEnvelope[] } | { ok: false; reason: string } {
  const r = bus.since(stream, afterSeq);
  if (!r.ok) return { ok: false, reason: r.reason };
  return { ok: true, events: r.events.filter((e) => e.visibility === 'public').map(forViewers) };
}

function sameHost(origin: string, host: string): boolean {
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

const LOOPBACK_NAMES = ['localhost', '127.0.0.1', '[::1]'];

/**
 * True when the Host header names the address this socket is bound to. A web
 * page whose own name resolves to this computer (DNS rebinding) sends its own
 * name as the Host, so it is refused before any route answers. The server on
 * this computer also answers to localhost and the loopback addresses on any
 * port, so the UI's dev server can proxy to it; a LAN server answers only to
 * its own address and port.
 */
export function hostAllowed(host: string | undefined, localAddress: string | undefined, localPort: number | undefined, tls: boolean): boolean {
  if (!host || !localAddress) return false;
  let u: URL;
  try {
    u = new URL(`${tls ? 'https' : 'http'}://${host}`);
  } catch {
    return false;
  }
  if (u.username || u.password || u.pathname !== '/' || u.search || u.hash) return false;
  const local = localAddress.replace(/^::ffff:/, '');
  const own = local.includes(':') ? `[${local}]` : local;
  if (u.hostname === own && Number(u.port || (tls ? 443 : 80)) === localPort) return true;
  return !tls && isLoopback(localAddress) && LOOPBACK_NAMES.includes(u.hostname);
}

const WRONG_HOST = "OpenArena answers only at this computer's own address. Open it by that address, not by another name.";

export function createOpenArenaServer(deps: ServerDeps): Server {
  const now = deps.now ?? (() => new Date());
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  const listener = (req: IncomingMessage, res: ServerResponse) => {
    try {
      handle(req, res);
    } catch {
      if (!res.headersSent) sendText(res, 500, 'OpenArena hit an error answering this request. Try again.');
      else res.end();
    }
  };
  const server: Server = deps.tls ? (createTlsServer({ cert: deps.tls.cert, key: deps.tls.key }, listener) as unknown as Server) : createServer(listener);

  function handle(req: IncomingMessage, res: ServerResponse): void {
    securityHeaders(res);
    if (!hostAllowed(req.headers.host, req.socket.localAddress, req.socket.localPort, Boolean(deps.tls))) return sendText(res, 403, WRONG_HOST);
    const url = new URL(req.url ?? '/', 'http://openarena.invalid');
    const path = url.pathname;
    if (frameableByDesk(path)) res.setHeader('Content-Security-Policy', CSP_FRAMEABLE);
    const method = req.method === 'HEAD' ? 'GET' : (req.method ?? 'GET');
    const rule = matchRoute(method, path);
    if (!rule) return sendText(res, 404, 'There is nothing at this address on OpenArena.');
    // LAN endpoints (HTTPS) never answer this-computer-only routes, whoever asks.
    if (rule.loopbackOnly && (deps.tls || !isLoopback(req.socket.remoteAddress))) {
      return sendText(res, 403, 'This page opens only on the OpenArena computer.');
    }
    if (deps.api?.handles(method, path)) {
      deps.api.handle(req, res, url).catch(() => {
        if (!res.headersSent) sendText(res, 500, 'OpenArena hit an error answering this request. Try again.');
        else res.end();
      });
      return;
    }

    if (path === '/api/health') return sendJson(res, 200, { ok: true, version: deps.version, stream: deps.getStream(), lastSeq: deps.getState().meta.lastSeq });
    if (path === '/api/time') {
      const t = now();
      return sendJson(res, 200, { now: t.getTime(), at: formatAt(t) });
    }
    if (path === '/api/state') return sendJson(res, 200, deps.getState());
    if (path === '/api/public-state') return sendJson(res, 200, publicState(deps.getState(), deps.getLive?.() ?? {}, deps.getPack?.() ?? null));
    if (path === '/api/public-season') return sendJson(res, 200, deps.getSeason ? deps.getSeason() : { pack: null, profile: null });
    if (path === '/api/interfaces') return sendJson(res, 200, listInterfaces());
    if (path === '/api/robot') {
      if (!deps.robot) return sendJson(res, 404, { ok: false, says: 'Robot control is not part of this build.' });
      return sendJson(res, 200, deps.robot.view());
    }
    if (method === 'POST' && path.startsWith('/api/robot/')) return void robotAction(req, res, path.slice('/api/robot/'.length));
    if (path === '/api/feed') {
      const stream = url.searchParams.get('stream') ?? deps.getStream();
      const afterSeq = Number.parseInt(url.searchParams.get('afterSeq') ?? '0', 10);
      if (!Number.isFinite(afterSeq) || afterSeq < 0) return sendJson(res, 400, { ok: false, says: 'afterSeq must be a whole number of 0 or more.' });
      return sendJson(res, 200, feed(deps.bus, stream, afterSeq));
    }
    if (path === '/ws') return sendText(res, 426, 'This address is for live updates. Screens connect to it on their own.');

    if (path === '/') return serveFrom(res, deps.surfacesDir, '/front/', says('surface.noEvent'));
    if (path.startsWith('/s/')) {
      const rest = path.slice('/s/'.length);
      if (rest.startsWith('_')) return sendText(res, 404, 'There is nothing at this address on OpenArena.');
      return serveFrom(res, deps.surfacesDir, `/${rest}`);
    }
    if (path === '/app' || path.startsWith('/app/')) {
      if (path === '/app') {
        res.writeHead(302, { Location: '/app/' });
        return void res.end();
      }
      const rest = path.slice('/app/'.length);
      // The operator UI is a single page: unknown paths without an extension get index.html.
      const target = rest === '' || !rest.split('/').pop()!.includes('.') ? '/index.html' : `/${rest}`;
      return serveFrom(res, deps.uiDir, target, 'The operator UI is not built yet. Run npm run build.');
    }
    return sendText(res, 404, 'There is nothing at this address on OpenArena.');
  }

  async function robotAction(req: IncomingMessage, res: ServerResponse, action: string): Promise<void> {
    if (!deps.robot) return sendJson(res, 404, { ok: false, says: 'Robot control is not part of this build.' });
    // A page from another site may not post here: JSON only, and the same origin when the browser says one.
    const origin = req.headers.origin;
    if ((origin !== undefined && !(req.headers.host !== undefined && sameHost(origin, req.headers.host))) || !String(req.headers['content-type'] ?? '').startsWith('application/json')) {
      return sendJson(res, 403, { ok: false, says: 'Robot actions come only from the OpenArena operator UI on this computer.' });
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_POST_BYTES) return sendJson(res, 413, { ok: false, says: 'That request is too large.' });
      chunks.push(chunk);
    }
    let body: unknown;
    try {
      body = chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return sendJson(res, 400, { ok: false, says: 'That request is not valid JSON.' });
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return sendJson(res, 400, { ok: false, says: 'That request is not a JSON object.' });
    const actor = deps.actorOf ? deps.actorOf(req) : { roles: [], label: 'loopback' };
    try {
      const r = await deps.robot.act(action, body as Record<string, unknown>, actor);
      if (r.ok) return sendJson(res, 200, r);
      return sendJson(res, r.status, { ok: false, says: r.says, ...(r.signIn ? { signIn: r.signIn } : {}) });
    } catch {
      return sendJson(res, 500, { ok: false, says: 'OpenArena hit an error on that robot action. Press Stop All if a robot is moving, then send the maintainers this event\'s logs folder.' });
    }
  }

  function serveFrom(res: ServerResponse, root: string | null, urlPath: string, missing = 'There is nothing at this address on OpenArena.'): void {
    if (!root) return sendText(res, 404, missing);
    const file = resolveInside(root, urlPath);
    if (!file) return sendText(res, 404, missing);
    sendFile(res, file);
  }

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', 'http://openarena.invalid');
    const origin = req.headers.origin;
    const host = req.headers.host;
    // A page from another site may not open a feed to this one, nor a page reached by another name.
    const hostOk = hostAllowed(host, req.socket.localAddress, req.socket.localPort, Boolean(deps.tls));
    const originOk = !origin || (host !== undefined && sameHost(origin, host));
    if (url.pathname !== '/ws' || !hostOk || !originOk) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => onSocket(ws, url, req));
  });

  function onSocket(ws: WebSocket, url: URL, req: IncomingMessage): void {
    let live = false;
    // The desk's projector preview is the desk looking, not a screen in the room: it is not counted.
    const preview = url.searchParams.get('preview') === '1';
    if (!preview) {
      deps.clients?.add(ws);
      deps.screens?.set(ws, screenFrom(url, req.socket.remoteAddress, now()));
    }
    const send = (msg: unknown) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
    };
    send({ t: 'hello', version: deps.version, stream: deps.getStream(), lastSeq: deps.getState().meta.lastSeq, now: now().getTime(), beatMs: BEAT_MS, ...(deps.startedAt ? { startedAt: deps.startedAt } : {}) });
    const unsubscribe = deps.bus.subscribe((event) => {
      if (live && event.visibility === 'public') send({ t: 'event', event: forViewers(event) });
      // Setup changes are private, but screens show some of what they set (names, the credit, the event theme): ask them to reload public state.
      else if (live && event.type === 'desk.event.set') send({ t: 'reload', reason: 'setup' });
    });
    let missed = 0;
    ws.on('pong', () => {
      missed = 0;
    });
    ws.on('message', (raw) => {
      missed = 0;
      let msg: { t?: unknown; stream?: unknown; afterSeq?: unknown; on?: unknown };
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg.t === 'resume') {
        const stream = typeof msg.stream === 'string' ? msg.stream : deps.getStream();
        const afterSeq = typeof msg.afterSeq === 'number' && msg.afterSeq >= 0 ? msg.afterSeq : 0;
        const r = stream === deps.getStream() ? feed(deps.bus, stream, afterSeq) : { ok: false as const, reason: 'otherStream' };
        if (r.ok) send({ t: 'events', stream, events: r.events });
        else send({ t: 'reload', reason: r.reason });
        live = true;
      } else if (msg.t === 'sound' && typeof msg.on === 'boolean') {
        // A field timer says whether its sound can be heard, for the desk.
        const seen = deps.screens?.get(ws);
        if (seen?.kind === 'timer') seen.sound = msg.on;
      }
    });
    const ping = setInterval(() => {
      if (missed >= MISSED_BEATS) return ws.terminate();
      missed += 1;
      send({ t: 'beat' });
      if (ws.readyState === ws.OPEN) ws.ping();
    }, BEAT_MS);
    ws.on('close', () => {
      deps.clients?.delete(ws);
      deps.screens?.delete(ws);
      clearInterval(ping);
      unsubscribe();
    });
  }

  server.on('close', () => {
    for (const client of wss.clients) client.terminate();
    wss.close();
  });
  return server;
}
