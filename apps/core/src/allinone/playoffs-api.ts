/**
 * Alliance selection and playoff routes, spliced into API_ROUTES
 * (allinone/api.ts). The desk or an Official runs them; the commands are in
 * allinone/playoffs.ts.
 */

import { says, type Role } from '@openarena/domain';
import type { ApiRoute } from './api.js';
import type { CommandResult } from './engine.js';
import type { Playoffs } from './playoffs.js';

type Deps = Parameters<ApiRoute['handle']>[0];
type Ctx = Parameters<ApiRoute['handle']>[1];
type Reply = Awaited<ReturnType<ApiRoute['handle']>>;

const fail = (status: number, text: string, problems?: string[], extra?: Record<string, unknown>): Reply => ({ status, body: { ok: false, says: text, ...(problems ? { problems } : {}), ...(extra ?? {}) } });

function fromCommand(r: CommandResult): Reply {
  if (!r.ok) return fail(r.status, r.says, r.problems, r.signIn ? { signIn: r.signIn } : undefined);
  return { status: 200, body: { ok: true, seq: r.events[r.events.length - 1]?.seq ?? null, ...(r.says ? { says: r.says } : {}) } };
}

const ROLES: Role[] = ['desk', 'official'];

/** The playoffs commands, or a refusal when this core runs none (no event set up). */
function run(d: Deps, act: (p: Playoffs) => CommandResult): Reply {
  const p = d.playoffs;
  if (!p) return fail(409, says('aio.eventNotSetUp'));
  return fromCommand(act(p));
}

const route = (path: string, text: string, handle: (p: Playoffs, c: Ctx) => CommandResult): ApiRoute => ({
  method: 'POST',
  path,
  roles: ROLES,
  signIn: 'desk',
  loopbackOnly: false,
  says: text,
  handle: (d, c) => run(d, (p) => handle(p, c)),
});

export const PLAYOFF_API_ROUTES: readonly ApiRoute[] = [
  route('/api/playoffs/selection/start', 'Starts or restarts alliance selection from the rankings.', (p, c) => p.startSelection(c.actor, c.body)),
  route('/api/playoffs/selection/answer', "Records an invited team's answer.", (p, c) => p.answer(c.actor, c.body)),
  route('/api/playoffs/selection/taking-part', 'Marks a team not taking part in the playoffs, or taking part again.', (p, c) => p.setTakingPart(c.actor, c.body)),
  route('/api/playoffs/selection/undo', 'Undoes the last answer, or reopens the alliances before the bracket.', (p, c) => p.undo(c.actor, c.body)),
  route('/api/playoffs/selection/finish', 'Sets the alliances.', (p, c) => p.finish(c.actor)),
  route('/api/playoffs/bracket/publish', 'Publishes the playoff bracket and schedules its first matches.', (p, c) => p.publish(c.actor, c.body)),
  route('/api/playoffs/selection/settings', 'Changes the alliance sizes, the pick order, or the pick clock.', (p, c) => p.desk.set(c.actor, c.body)),
  route('/api/playoffs/selection/invite', 'Invites a team and stops the clock.', (p, c) => p.desk.invite(c.actor, c.body)),
  route('/api/playoffs/selection/step', "Records the invited team's answer, a skip, or a team that is not here.", (p, c) => p.desk.step(c.actor, c.body)),
  route('/api/playoffs/selection/clock', 'Starts, pauses, or changes the pick clock or the break.', (p, c) => p.desk.clock(c.actor, c.body)),
  route('/api/playoffs/selection/restart', 'Takes back every pick and opens roll call again.', (p, c) => p.desk.takeBack(c.actor, c.body)),
  route('/api/playoffs/roll-call', 'Marks a team HERE, LEFT, or not asked.', (p, c) => p.desk.rollCall(c.actor, c.body)),
  route('/api/playoffs/roll-call/page', 'Puts the teams that have not answered on the screens.', (p, c) => p.desk.page(c.actor, c.body)),
  route('/api/playoffs/roll-call/clock', 'Runs the break before alliance selection.', (p, c) => p.desk.breakBefore(c.actor, c.body)),
  route('/api/playoffs/lineup', 'Sets which teams of an alliance play its next match.', (p, c) => p.setLineup(c.actor, c.body)),
  route('/api/playoffs/backup', 'Calls in a backup team for an alliance.', (p, c) => p.callBackup(c.actor, c.body)),
];
