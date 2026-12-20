/**
 * The all-in-one API: sign-in, codes, event setup, schedule, match control,
 * scorer entries, head referee review, corrections, exports, and backups.
 *
 * Every route is listed in API_ROUTES with the roles that may use it;
 * the server answers nothing else. Codes arrive only in POST bodies.
 * Every POST must be JSON from this site: a request whose Origin names another
 * site is refused, so a page elsewhere cannot act with a tablet's session.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AnyEnvelope } from '@fieldside/event-log';
import { CODED_ROLES, ROLE_LABELS, message, says, type Role } from '@fieldside/domain';
import type { EventFolder } from '../folder.js';
import { isCodedRole, type CodeStore, type Lockouts, type Sessions, MISS_DELAY_MS } from './auth.js';
import { BACKUP_AMBER_MS, backupProblems, type BackupStore } from './backup.js';
import type { Actor, CommandResult, Engine } from './engine.js';
import { EXPORT_NAMES, buildExport, writeExports, type ExportName } from './exports-writer.js';
import { allPaths, pathsForStation } from '@fieldside/domain';
import type { PackRegistry } from './packs.js';

export interface ApiDeps {
  engine: Engine;
  packs: PackRegistry;
  codes: CodeStore;
  sessions: Sessions;
  lockouts: Lockouts;
  backups: BackupStore;
  folder: EventFolder;
  events: () => AnyEnvelope[];
  /** Writes a backup now and logs it; returns what happened. */
  backupNow: (why: 'commit' | 'manual' | 'interval') => { ok: boolean; reason: string | null } | null;
  /** Stages a restore for the next start. */
  stageRestore: (path: string) => string[];
  /** Logs that a setting section changed (never values). */
  configChanged: (section: string, byRole: string) => void;
  now: () => number;
  /** Waits; tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
}

interface Ctx {
  req: IncomingMessage;
  url: URL;
  body: Record<string, unknown>;
  actor: Actor;
  sessionToken: string | undefined;
  device: string;
  loopback: boolean;
}

interface Reply {
  status: number;
  body: unknown;
  headers?: Record<string, string | string[]>;
  raw?: { contentType: string; text: string; filename: string };
}

export interface ApiRoute {
  method: 'GET' | 'POST';
  path: string;
  /** Roles that may use it; empty means anyone, signed in or not. */
  roles: Role[];
  loopbackOnly: boolean;
  says: string;
  handle: (d: ApiDeps, c: Ctx) => Reply | Promise<Reply>;
}

const ok = (body: unknown = { ok: true }): Reply => ({ status: 200, body });
const fail = (status: number, text: string, problems?: string[]): Reply => ({ status, body: { ok: false, says: text, ...(problems ? { problems } : {}) } });

function fromCommand(r: CommandResult, extra?: (body: unknown) => Record<string, unknown>): Reply {
  if (!r.ok) return fail(r.status, r.says, r.problems);
  return ok({ ok: true, seq: r.events[r.events.length - 1]?.seq ?? null, ...(r.body !== undefined ? (extra ? extra(r.body) : { result: r.body }) : {}) });
}

const DESK: Role[] = ['desk'];
const REVIEW: Role[] = ['desk', 'official'];
const OFFICIAL: Role[] = ['official', 'desk'];
const ADMIN: Role[] = ['admin'];
const SCORER: Role[] = ['scorer'];
const ANY: Role[] = [];

/** Every all-in-one route. The core's route table includes these. */
export const API_ROUTES: readonly ApiRoute[] = [
  {
    method: 'GET',
    path: '/api/session',
    roles: ANY,
    loopbackOnly: false,
    says: 'Which roles this device is signed in with, and whether codes are set.',
    handle: (d, c) =>
      ok({
        roles: c.actor.roles,
        firstRun: !d.codes.has('admin'),
        codesSet: Object.fromEntries(CODED_ROLES.map((r) => [r, d.codes.has(r)])),
        loopback: c.loopback,
        firstRunSays: says('auth.firstRun'),
      }),
  },
  { method: 'POST', path: '/api/session/sign-in', roles: ANY, loopbackOnly: false, says: 'Signs in with a role code.', handle: signIn },
  {
    method: 'POST',
    path: '/api/session/sign-out',
    roles: ANY,
    loopbackOnly: false,
    says: 'Signs this device out.',
    handle: (d, c) => {
      d.sessions.end(c.sessionToken);
      return { status: 200, body: { ok: true }, headers: { 'Set-Cookie': cookie('fs_session', '', 0) } };
    },
  },
  { method: 'POST', path: '/api/codes/set', roles: ANY, loopbackOnly: false, says: 'Sets a role code (the admin code first, on this computer).', handle: setCode },
  { method: 'GET', path: '/api/codes/lockouts', roles: ADMIN, loopbackOnly: false, says: 'Devices locked out after wrong codes.', handle: (d) => ok({ lockouts: d.lockouts.list() }) },
  {
    method: 'POST',
    path: '/api/codes/lockouts/clear',
    roles: ADMIN,
    loopbackOnly: false,
    says: 'Clears one lockout.',
    handle: (d, c) => (d.lockouts.clear(String(c.body.device ?? ''), String(c.body.door ?? '')) ? ok() : fail(404, 'That lockout is not on the list.')),
  },

  { method: 'POST', path: '/api/event/settings', roles: ADMIN, loopbackOnly: false, says: 'Saves the event settings.', handle: (d, c) => fromCommand(d.engine.setEvent(c.actor, c.body as never)) },
  { method: 'POST', path: '/api/event/mode', roles: ADMIN, loopbackOnly: false, says: 'Sets the field system mode between matches.', handle: (d, c) => fromCommand(d.engine.setMode(c.actor, c.body)) },
  { method: 'POST', path: '/api/teams/import', roles: ADMIN, loopbackOnly: false, says: 'Imports the team list from CSV.', handle: (d, c) => fromCommand(d.engine.importTeams(c.actor, c.body.csv)) },
  {
    method: 'GET',
    path: '/api/packs',
    roles: ANY,
    loopbackOnly: false,
    says: 'Season packs and program profiles on this computer (game rules, public).',
    handle: (d) =>
      ok({
        packs: d.packs.packs().map((p) => ({ packId: p.packId, programId: p.programId, gameName: p.gameName, seasonLabel: p.seasonLabel, fictional: p.fictional })),
        profiles: d.packs.profiles().map((p) => ({ programId: p.programId, displayName: p.displayName, fieldSystems: p.fieldSystems, matchLevels: p.matchLevels })),
      }),
  },
  { method: 'GET', path: '/api/pack', roles: ANY, loopbackOnly: false, says: 'The event\'s season pack (game rules, public).', handle: (d) => ok({ pack: d.engine.pack(), stations: d.engine.stations(), sideIds: d.engine.sideIds() }) },

  { method: 'POST', path: '/api/schedule/generate', roles: ADMIN, loopbackOnly: false, says: 'Generates a draft schedule.', handle: (d, c) => fromCommand(d.engine.generateSchedule(c.actor, c.body as never)) },
  { method: 'POST', path: '/api/schedule/publish', roles: ADMIN, loopbackOnly: false, says: 'Publishes a draft schedule.', handle: (d, c) => fromCommand(d.engine.publishSchedule(c.actor, c.body)) },

  { method: 'POST', path: '/api/match/load', roles: DESK, loopbackOnly: false, says: 'Loads a match on its field.', handle: (d, c) => fromCommand(d.engine.loadMatch(c.actor, c.body)) },
  { method: 'POST', path: '/api/match/unload', roles: OFFICIAL, loopbackOnly: false, says: 'Unloads a match.', handle: (d, c) => fromCommand(d.engine.unloadMatch(c.actor, c.body)) },
  { method: 'POST', path: '/api/match/start', roles: DESK, loopbackOnly: false, says: 'Starts the match clock.', handle: (d, c) => fromCommand(d.engine.startMatch(c.actor, c.body)) },
  { method: 'POST', path: '/api/match/end', roles: DESK, loopbackOnly: false, says: 'Ends a running match early.', handle: (d, c) => fromCommand(d.engine.endMatch(c.actor, c.body)) },
  { method: 'POST', path: '/api/match/abort', roles: OFFICIAL, loopbackOnly: false, says: 'Aborts a match (Official).', handle: (d, c) => fromCommand(d.engine.abortMatch(c.actor, c.body)) },
  { method: 'POST', path: '/api/match/replay', roles: OFFICIAL, loopbackOnly: false, says: 'Sets a match for a replay (Official).', handle: (d, c) => fromCommand(d.engine.replayMatch(c.actor, c.body)) },
  { method: 'POST', path: '/api/match/resume', roles: OFFICIAL, loopbackOnly: false, says: 'Scores a stopped match from what was played (Official).', handle: (d, c) => fromCommand(d.engine.resumeMatch(c.actor, c.body)) },
  { method: 'POST', path: '/api/match/post', roles: DESK, loopbackOnly: false, says: 'Posts a committed result to the screens.', handle: (d, c) => fromCommand(d.engine.postMatch(c.actor, c.body)) },

  { method: 'GET', path: '/api/score/context', roles: SCORER, loopbackOnly: false, says: 'What a scorer tablet needs: its station, the pack, and open matches.', handle: scoreContext },
  { method: 'POST', path: '/api/score/presence', roles: SCORER, loopbackOnly: false, says: 'A scorer tablet says it is here.', handle: (d, c) => fromCommand(d.engine.heartbeat(c.actor, c.body.stationId)) },
  { method: 'POST', path: '/api/score/entry', roles: SCORER, loopbackOnly: false, says: 'A scorer station\'s breakdown for one match.', handle: (d, c) => fromCommand(d.engine.scoreEntry(c.actor, c.body)) },

  { method: 'GET', path: '/api/review', roles: REVIEW, loopbackOnly: false, says: 'The head referee panel view of one match.', handle: reviewView },
  { method: 'POST', path: '/api/review/start', roles: REVIEW, loopbackOnly: false, says: 'Starts head referee review.', handle: (d, c) => fromCommand(d.engine.startReview(c.actor, c.body)) },
  { method: 'POST', path: '/api/review/adjust', roles: REVIEW, loopbackOnly: false, says: 'Sets values on the head referee panel, with a reason.', handle: (d, c) => fromCommand(d.engine.adjust(c.actor, c.body)) },
  { method: 'POST', path: '/api/review/lost', roles: REVIEW, loopbackOnly: false, says: 'Marks a scorer station lost for one match.', handle: (d, c) => fromCommand(d.engine.markStationLost(c.actor, c.body)) },
  { method: 'POST', path: '/api/review/return', roles: REVIEW, loopbackOnly: false, says: 'Sends a match back to its scorers.', handle: (d, c) => fromCommand(d.engine.returnToScorers(c.actor, c.body)) },
  { method: 'POST', path: '/api/review/commit', roles: REVIEW, loopbackOnly: false, says: 'Commits a result as the event\'s record.', handle: commit },
  { method: 'POST', path: '/api/review/confirm-restore', roles: REVIEW, loopbackOnly: false, says: 'Confirms the next match after a restore.', handle: (d, c) => fromCommand(d.engine.confirmRestore(c.actor, c.body)) },

  { method: 'POST', path: '/api/correction', roles: ['official'], loopbackOnly: false, says: 'Corrects a committed score (Official).', handle: correction },
  { method: 'POST', path: '/api/dispute', roles: ['official'], loopbackOnly: false, says: 'Records a team\'s request for review and its outcome.', handle: (d, c) => fromCommand(d.engine.dispute(c.actor, c.body)) },

  { method: 'GET', path: '/api/export/*', roles: ['desk', 'official', 'admin'], loopbackOnly: false, says: 'Downloads one export.', handle: exportFile },
  {
    method: 'POST',
    path: '/api/export/write',
    roles: ['desk', 'admin'],
    loopbackOnly: false,
    says: 'Writes every export to the event folder.',
    handle: (d) => ok({ ok: true, written: writeExports(d.engine, d.folder, d.events) }),
  },

  { method: 'GET', path: '/api/backup', roles: ['desk', 'admin', 'official'], loopbackOnly: false, says: 'Backup location label and the last backup.', handle: backupStatus },
  {
    method: 'POST',
    path: '/api/backup/now',
    roles: ['desk', 'admin'],
    loopbackOnly: false,
    says: 'Writes a backup now.',
    handle: (d) => {
      const r = d.backupNow('manual');
      if (!r) return fail(409, says('backup.noLocation'));
      return r.ok ? ok() : fail(500, `${r.reason ?? ''} ${message('backup.failed').todo}`.trim());
    },
  },
  {
    method: 'POST',
    path: '/api/backup/location',
    roles: ADMIN,
    loopbackOnly: true,
    says: 'Sets the backup folder (on this computer).',
    handle: (d, c) => {
      const problems = d.backups.setTarget(c.body.path, c.body.label, d.folder.root);
      if (problems.length > 0) return fail(422, 'The backup folder was not set.', problems);
      d.configChanged('backup', 'admin');
      const r = d.backupNow('manual');
      return ok({ ok: true, firstBackup: r });
    },
  },
  {
    method: 'POST',
    path: '/api/backup/restore',
    roles: ADMIN,
    loopbackOnly: true,
    says: 'Stages a restore from a backup folder for the next start (on this computer).',
    handle: (d, c) => {
      const path = typeof c.body.path === 'string' ? c.body.path.trim() : '';
      const problems = path ? backupProblems(path) : ['Type the backup folder to restore from.'];
      if (problems.length > 0) return fail(422, 'Nothing was restored.', problems);
      const staged = d.stageRestore(path);
      if (staged.length > 0) return fail(500, 'Nothing was restored.', staged);
      return ok({ ok: true, says: 'Restart Fieldside to finish the restore. The current event folder is kept beside the restored one.' });
    },
  },
];

function cookie(name: string, value: string, maxAgeSec: number): string {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}`;
}

async function signIn(d: ApiDeps, c: Ctx): Promise<Reply> {
  const role = c.body.role;
  const code = c.body.code;
  if (!isCodedRole(role)) return fail(422, 'Choose a role to sign in as.');
  if (!d.codes.has(role)) return fail(409, says('auth.noCodeForRole'));
  const locked = d.lockouts.lockedFor(c.device, role);
  if (locked > 0) return fail(423, `${message('auth.locked').what} Try again in ${Math.ceil(locked / 1000)} seconds, or ask the admin to clear it.`);
  if (typeof code !== 'string' || !d.codes.verify(role, code)) {
    await (d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(MISS_DELAY_MS);
    const lock = d.lockouts.miss(c.device, role);
    return fail(401, lock > 0 ? `${message('auth.wrongCode').what} This device is locked at this door for ${Math.round(lock / 1000)} seconds.` : says('auth.wrongCode'));
  }
  d.lockouts.succeed(c.device, role);
  const session = d.sessions.grant(c.sessionToken, role);
  const maxAge = Math.max(1, Math.floor((session.expiresAt - d.now()) / 1000));
  return { status: 200, body: { ok: true, roles: session.roles }, headers: { 'Set-Cookie': cookie('fs_session', session.token, maxAge) } };
}

function setCode(d: ApiDeps, c: Ctx): Reply {
  const role = c.body.role;
  const code = c.body.code;
  if (!isCodedRole(role)) return fail(422, 'Choose a role.');
  if (typeof code !== 'string') return fail(422, 'Type the new code.');
  const firstRun = !d.codes.has('admin');
  if (firstRun) {
    if (role !== 'admin') return fail(409, says('auth.firstRun'));
    if (!c.loopback) return fail(403, 'The first admin code is set on the Fieldside computer itself.');
  } else if (!c.actor.roles.includes('admin')) {
    return fail(403, 'Setting a code needs the admin code.');
  }
  const problems = d.codes.set(role, code, new Date(d.now()));
  if (problems.length > 0) return fail(422, `The ${ROLE_LABELS[role]} code was not set.`, problems);
  // Changing a code signs out every session that used it.
  d.sessions.revokeRole(role);
  d.configChanged('codes', 'admin');
  if (firstRun) {
    const session = d.sessions.grant(c.sessionToken, 'admin');
    const maxAge = Math.max(1, Math.floor((session.expiresAt - d.now()) / 1000));
    return { status: 200, body: { ok: true, roles: session.roles }, headers: { 'Set-Cookie': cookie('fs_session', session.token, maxAge) } };
  }
  return ok();
}

function scoreContext(d: ApiDeps, c: Ctx): Reply {
  const e = d.engine;
  const pack = e.pack();
  const stationId = c.url.searchParams.get('station');
  const stations = e.stations();
  const station = stations.find((s) => s.stationId === stationId) ?? null;
  const state = e.state;
  const open = state.matches.order
    .map((k) => state.matches.byKey[k]!)
    .filter((m) => m.state === 'loaded' || m.state === 'running' || m.state === 'scoring' || m.state === 'underReview')
    .map((m) => ({
      matchKey: m.match.matchKey,
      fieldId: m.match.fieldId,
      state: m.state,
      sides: m.match.sides,
      paths: station && pack ? Object.fromEntries([...pathsForStation(pack, station, m.match.sides)].map(([p, info]) => [p, { label: info.label, kind: info.field.kind, min: info.field.min ?? null, max: info.field.max ?? null, choices: info.field.choices ?? null, side: info.side, entry: info.field.entry }])) : {},
      myEntry: station ? (state.scoring.entries[m.match.matchKey]?.[station.stationId] ?? null) : null,
    }));
  return ok({ mode: state.mode, packName: pack?.gameName ?? null, stations, station, matches: open, says: state.mode.fieldMode !== 'allInOne' ? says('mode.linkedStandby') : null });
}

function reviewView(d: ApiDeps, c: Ctx): Reply {
  const e = d.engine;
  const pack = e.pack();
  const state = e.state;
  const matchKey = c.url.searchParams.get('match');
  const candidates = state.matches.order
    .map((k) => state.matches.byKey[k]!)
    .filter((m) => m.state === 'running' || m.state === 'scoring' || m.state === 'underReview' || m.state === 'committed' || m.state === 'aborted');
  const key = matchKey ?? candidates.find((m) => m.state === 'scoring' || m.state === 'underReview')?.match.matchKey ?? null;
  const view = key ? e.reviewView(key) : null;
  const now = d.now();
  return ok({
    mode: state.mode,
    candidates: candidates.map((m) => ({ matchKey: m.match.matchKey, state: m.state })),
    matchKey: key,
    view: view
      ? {
          ...view,
          paths: pack ? Object.fromEntries([...allPaths(pack, view.record.match.sides)].map(([p, info]) => [p, { label: info.label, kind: info.field.kind, min: info.field.min ?? null, max: info.field.max ?? null, choices: info.field.choices ?? null, side: info.side, entry: info.field.entry }])) : {},
          entries: state.scoring.entries[key!] ?? {},
          lost: state.scoring.lost[key!] ?? {},
          result: state.scoring.results[key!] ?? null,
        }
      : null,
    stations: e.stations().map((s) => ({ ...s, lastSeenMsAgo: e.presence.has(s.stationId) ? now - e.presence.get(s.stationId)! : null })),
    restoredAwaitingConfirm: state.ops.restoredAwaitingConfirm,
    nextUnplayed: e.nextUnplayed(),
    reviewWaiting: says('aio.reviewWaiting'),
  });
}

function commit(d: ApiDeps, c: Ctx): Reply {
  const r = d.engine.commit(c.actor, c.body);
  if (r.ok) d.backupNow('commit');
  return fromCommand(r);
}

function correction(d: ApiDeps, c: Ctx): Reply {
  const r = d.engine.correct(c.actor, c.body);
  if (r.ok) d.backupNow('commit');
  return fromCommand(r);
}

function exportFile(d: ApiDeps, c: Ctx): Reply {
  const name = c.url.pathname.slice('/api/export/'.length) as ExportName;
  if (!(EXPORT_NAMES as readonly string[]).includes(name)) return fail(404, `There is no export called "${name}".`);
  const f = buildExport(d.engine, name, d.events);
  if (!f) return fail(409, says('aio.eventNotSetUp'));
  const filename = `${d.engine.eventKey()}-${name}`;
  return { status: 200, body: null, raw: { contentType: f.contentType, text: f.body, filename } };
}

function backupStatus(d: ApiDeps): Reply {
  const t = d.backups.target();
  const last = d.engine.state.ops.lastGoodBackup;
  const ageMs = last ? d.now() - Date.parse(last.at) : null;
  return ok({
    target: t ? { label: t.label, path: t.path } : null,
    lastBackup: d.engine.state.ops.lastBackup,
    lastGoodBackup: last,
    ageMs,
    amber: ageMs === null || ageMs > BACKUP_AMBER_MS,
    says: !t ? says('backup.noLocation') : ageMs === null || ageMs > BACKUP_AMBER_MS ? says('backup.stale') : null,
    restoredAwaitingConfirm: d.engine.state.ops.restoredAwaitingConfirm,
  });
}

// ---------------------------------------------------------------------------
// HTTP plumbing
// ---------------------------------------------------------------------------

export function findApiRoute(method: string, path: string): ApiRoute | null {
  for (const r of API_ROUTES) {
    if (r.method !== method) continue;
    if (r.path.endsWith('*') ? path.startsWith(r.path.slice(0, -1)) && path.length > r.path.length - 1 : path === r.path) {
      // A literal route wins over a prefix route.
      if (r.path.endsWith('*') && API_ROUTES.some((x) => x.method === method && x.path === path)) continue;
      return r;
    }
  }
  return null;
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

const BODY_LIMIT = 1024 * 1024;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > BODY_LIMIT) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sameHost(origin: string, host: string | undefined): boolean {
  try {
    return host !== undefined && new URL(origin).host === host;
  } catch {
    return false;
  }
}

function send(res: ServerResponse, reply: Reply): void {
  const headers: Record<string, string | string[]> = { 'Cache-Control': 'no-store', ...(reply.headers ?? {}) };
  if (reply.raw) {
    headers['Content-Type'] = reply.raw.contentType;
    headers['Content-Disposition'] = `attachment; filename="${reply.raw.filename.replace(/[^A-Za-z0-9._-]/g, '-')}"`;
    res.writeHead(reply.status, headers);
    res.end(reply.raw.text);
    return;
  }
  headers['Content-Type'] = 'application/json; charset=utf-8';
  res.writeHead(reply.status, headers);
  res.end(JSON.stringify(reply.body));
}

/**
 * Handles a request when it is an all-in-one route; returns false otherwise.
 * The core's route table already allowed the method and path.
 */
export function handleApi(d: ApiDeps, req: IncomingMessage, res: ServerResponse, url: URL): boolean {
  const method = req.method === 'HEAD' ? 'GET' : (req.method ?? 'GET');
  const route = findApiRoute(method, url.pathname);
  if (!route) return false;
  void (async () => {
    const cookies = parseCookies(req.headers.cookie);
    const setCookies: string[] = [];
    let device = cookies.fs_device;
    if (!device || !/^[A-Za-z0-9_-]{16,64}$/.test(device)) {
      device = (await import('node:crypto')).randomBytes(18).toString('base64url');
      setCookies.push(`fs_device=${device}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`);
    }
    const session = d.sessions.get(cookies.fs_session);
    const actor: Actor = { roles: session?.roles ?? [] };
    const addr = req.socket.remoteAddress;
    const loopback = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
    const finish = (reply: Reply) => {
      if (setCookies.length > 0) {
        const existing = reply.headers?.['Set-Cookie'];
        reply.headers = { ...(reply.headers ?? {}), 'Set-Cookie': [...setCookies, ...(existing ? (Array.isArray(existing) ? existing : [existing]) : [])] };
      }
      send(res, reply);
    };
    if (url.searchParams.has('code')) {
      // Codes never travel in a URL. The value is not logged.
      console.warn(`Refused a code sent in a query string to ${url.pathname}.`);
    }
    if (route.loopbackOnly && !loopback) return finish(fail(403, 'This opens only on the Fieldside computer.'));
    if (route.roles.length > 0 && !route.roles.some((r) => actor.roles.includes(r))) {
      return finish(fail(session ? 403 : 401, `${message('auth.needRole').what} It needs: ${route.roles.map((r) => ROLE_LABELS[r]).join(' or ')}.`));
    }
    let body: Record<string, unknown> = {};
    if (method === 'POST') {
      const origin = req.headers.origin;
      if (origin && !sameHost(origin, req.headers.host)) return finish(fail(403, 'A page from another site cannot act on Fieldside.'));
      if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return finish(fail(415, 'Send JSON.'));
      try {
        const text = await readBody(req);
        const parsed = text ? (JSON.parse(text) as unknown) : {};
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return finish(fail(400, 'The request body must be a JSON object.'));
        body = parsed as Record<string, unknown>;
      } catch {
        return finish(fail(400, 'The request body is not readable JSON, or it is larger than 1 MB.'));
      }
    }
    try {
      finish(await route.handle(d, { req, url, body, actor, sessionToken: session?.token ?? cookies.fs_session, device, loopback }));
    } catch (err) {
      const problems = (err as { problems?: Array<{ message: string }> }).problems;
      finish(fail(500, 'Fieldside could not do that. Nothing was changed. Try again.', problems?.map((p) => p.message)));
    }
  })();
  return true;
}
