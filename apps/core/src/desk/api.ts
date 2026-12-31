/**
 * The setup dashboard's API. Every route is listed in ../routes.ts. A POST
 * from another site is refused, and every refusal is one plain sentence.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { says } from '@openarena/domain';
import { asking } from '../answers.js';
import { Line } from '../folder.js';
import { LogWriteError } from '../log.js';
import { alertRoutes } from './alertRoutes.js';
import { CROWD_SETTINGS, crowdRoutes } from './crowdRoutes.js';
import { eventRoutes } from './eventRoutes.js';
import { SetupWriteError } from './eventStore.js';
import { createDeskInfo } from './info.js';
import { SavedNotLogged, createDeskKit, type DeskDeps } from './kit.js';
import { MAX_BODY, SIGNED_OUT_BODY, json, readBody, refuse, requestContext, sameOrigin } from './request.js';
import { ruleRoutes } from './ruleRoutes.js';
import { sessionRoutes } from './sessionRoutes.js';
import { settingsRoutes } from './settingsRoutes.js';

/** Changes of event.json and teams.json: each is checked on what the one before it saved. */
const EVENT_FILES = /^\/api\/(event|teams)\/|^\/api\/wizard\/finish$/;
/** The admin code, and turning on what an easy one keeps off. */
const CODES = /^\/api\/(codes\/change|wizard\/admin-code|settings\/experimental|settings\/second-desk)$/;

const SECOND_DESK = '/api/settings/second-desk';
const RAISE = '/api/emergency/raise';

export function createDeskApi(deps: DeskDeps) {
  const eventFiles = new Line();
  const codes = new Line();
  let turns = 0;
  /** What a change waits for, or null: nothing that makes something safer waits for a save someone else asked for. */
  const lineFor = (path: string, body: Record<string, unknown>): Line | null =>
    EVENT_FILES.test(path) ? eventFiles : CODES.test(path) && !(path === SECOND_DESK ? body.on === false : body.ftcRobotControlUnverified === false) ? codes : null;
  const kit = createDeskKit(deps);
  const { routes } = kit;
  const deskInfo = createDeskInfo(deps);
  kit.on('GET', '/api/desk', (ctx) => json(ctx, 200, deskInfo(ctx)));
  sessionRoutes(kit);
  eventRoutes(kit);
  ruleRoutes(kit);
  settingsRoutes(kit);
  alertRoutes(kit);
  const crowdFirst = crowdRoutes(kit, eventFiles);

  return {
    handles(method: string, path: string): boolean {
      return routes.has(`${method} ${path}`);
    },
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
      const method = req.method === 'HEAD' ? 'GET' : (req.method ?? 'GET');
      const handler = routes.get(`${method} ${url.pathname}`)!;
      const ctx = requestContext(req, res, url, deps.access, deps.deskTrust, deps.secondDesk);
      // Codes never travel in an address or a header.
      if ([...url.searchParams.keys()].some((k) => /code|pin|pass/i.test(k)) || Object.keys(req.headers).some((h) => h === 'authorization' || /^x-.*(code|pin|pass)/i.test(h))) {
        console.warn(`Refused a request to ${url.pathname} that carried a code in its address or headers (the value was not logged).`);
        return refuse(ctx, 400, says('access.codeInUrl'));
      }
      if (method === 'POST') {
        if (!sameOrigin(req)) return refuse(ctx, 403, says('access.wrongOrigin'));
        // The desk window has no session, and it imports team lists.
        const body = await readBody(req, ctx.session || ctx.deskTrusted ? MAX_BODY : SIGNED_OUT_BODY);
        if (body === 'tooLarge') return refuse(ctx, 413, 'That request is too large, so nothing was changed. Send a smaller one, or sign in first.');
        if (body === null) return refuse(ctx, 400, 'OpenArena could not read that request. Reload the page and try again.');
        ctx.body = body;
        ctx.turn = turns += 1;
      }
      try {
        const line = method === 'POST' ? lineFor(url.pathname, ctx.body) : null;
        // Asked again once it is this one's turn: from here on it is saved whole. The banner never waits for a sign-in.
        if (url.pathname === CROWD_SETTINGS && (kit.secondEnded(ctx) || !crowdFirst(ctx))) return;
        const run = async () => (method === 'POST' && url.pathname !== RAISE && kit.secondEnded(ctx) ? undefined : handler(ctx));
        await (line ? line.add(run) : run()).finally(() => deps.crowd.left(ctx));
      } catch (err) {
        if (res.headersSent) throw err;
        const partly = err instanceof LogWriteError && asking.getStore()?.wrote === true;
        refuse(ctx, 500, partly ? says('log.partlySaved') : err instanceof SavedNotLogged || err instanceof LogWriteError || err instanceof SetupWriteError ? err.message : 'OpenArena hit an error answering this request. Try again.');
      }
    },
  };
}
