/**
 * HOLD EVENT routes, spliced into API_ROUTES (allinone/api.ts). The hold begins
 * with the first press; why comes after. The engine refuses every load and
 * start while it is on (engine.ts, holdGate). Stops never pass through here.
 */

import type { HoldReason } from '@openarena/event-log';
import { HOLD_REASONS, HOLD_SAYS, HOLD_WORDS, type HoldState } from '@openarena/domain';
import type { ApiDeps, ApiRoute } from './api.js';

type Ctx = Parameters<ApiRoute['handle']>[1];
type Reply = Awaited<ReturnType<ApiRoute['handle']>>;

const refuse = (status: number, says: string, code?: string): Reply => ({ status, body: { ok: false, says, ...(code ? { code } : {}) } });
const ok = (d: ApiDeps): Reply => ({ status: 200, body: { ok: true, hold: d.engine.state.hold ?? null } });

/** The desk computer may be signed in as Official too; there it is still the desk. */
const jobOf = (c: Ctx): HoldState['heldBy'] => (c.actor.roles.includes('desk') ? 'desk' : 'headReferee');
const name = (says: string, job: HoldState['heldBy']) => says.replace('{job}', HOLD_WORDS[job].toLowerCase());

function start(d: ApiDeps, c: Ctx): Reply {
  // A second press, or one from the other job, keeps the first hold and its time.
  if (d.engine.state.hold) return ok(d);
  const heldBy = jobOf(c);
  d.engine.writeDesk('desk.hold.set', { heldBy, reason: null }, heldBy);
  return ok(d);
}

function why(d: ApiDeps, c: Ctx): Reply {
  const hold = d.engine.state.hold;
  if (!hold) return refuse(409, HOLD_SAYS.notHeld);
  if (!HOLD_REASONS.includes(c.body.reason as HoldReason)) return refuse(422, HOLD_SAYS.badReason);
  if (hold.heldBy !== jobOf(c)) return refuse(403, name(HOLD_SAYS.notYours, hold.heldBy));
  if (hold.reason !== c.body.reason) d.engine.writeDesk('desk.hold.set', { heldBy: hold.heldBy, reason: c.body.reason }, hold.heldBy);
  return ok(d);
}

function end(d: ApiDeps, c: Ctx): Reply {
  const hold = d.engine.state.hold;
  // `at` is the hold the page shows, so a late press never ends a newer one.
  if (!hold || (c.body.at !== undefined && c.body.at !== hold.at)) return refuse(409, HOLD_SAYS.notHeld);
  const job = jobOf(c);
  if (hold.heldBy !== job && c.body.sure !== true) return refuse(409, name(HOLD_SAYS.otherHolds, hold.heldBy), 'confirm');
  d.engine.writeDesk('desk.hold.ended', { byRole: job }, job);
  return ok(d);
}

const route = (path: string, says: string, handle: ApiRoute['handle']): ApiRoute => ({ method: 'POST', path, roles: ['desk', 'official'], loopbackOnly: false, says, handle });

export const HOLD_API_ROUTES: readonly ApiRoute[] = [
  { method: 'GET', path: '/api/hold', roles: ['desk', 'official', 'referee', 'scorer'], loopbackOnly: false, says: 'Whether the event is held, by which job, and why, for every crew screen.', handle: (d) => ok(d) },
  route('/api/hold/start', 'Holds the event: nothing loads and nothing starts.', start),
  route('/api/hold/why', 'Says why the event is held.', why),
  route('/api/hold/end', 'Ends the hold.', end),
];
