/**
 * Pit layout routes, spliced into API_ROUTES (allinone/api.ts). Changes take
 * the same rights as the team list: the admin, at a desk. The view has
 * locks and reasons, so it needs the desk or the admin.
 */

import { says } from '@openarena/domain';
import { secondMay } from '../desk/second-desk.js';
import type { ApiRoute } from './api.js';
import type { CommandResult } from './engine.js';
import type { Pits } from './pits.js';

type Ctx = Parameters<ApiRoute['handle']>[1];
type Reply = Awaited<ReturnType<ApiRoute['handle']>>;

const none = (): Reply => ({ status: 409, body: { ok: false, says: says('aio.eventNotSetUp') } });

/** Every change answers with the layout after it, so the page needs no second read. */
function reply(p: Pits, r: CommandResult): Reply {
  if (r.ok) return { status: 200, body: { ok: true, says: r.says, seq: r.events[0]!.seq, pits: p.view() } };
  const { status, says: text, problems, code } = r;
  return { status, body: { ok: false, says: text, ...(problems ? { problems } : {}), ...(code ? { code } : {}) } };
}

const route = (action: string, text: string, run: (p: Pits, c: Ctx) => CommandResult): ApiRoute => ({
  method: 'POST',
  path: `/api/pits/${action}`,
  roles: ['admin'],
  ...secondMay('Setup work, with the admin sign-in.'),
  says: text,
  handle: (d, c) => (d.pits ? reply(d.pits, run(d.pits, c)) : none()),
});

export const PITS_API_ROUTES: readonly ApiRoute[] = [
  { method: 'GET', path: '/api/pits', roles: ['desk', 'admin'], signIn: 'desk', ...secondMay('The Pits page reads it.'), says: 'The pit layout, with locks and reasons, for the operator UI.', handle: (d) => (d.pits ? { status: 200, body: { ok: true, pits: d.pits.view() } } : none()) },
  route('layout', 'Sets the pit areas, and places the teams at random when asked.', (p, c) => p.setLayout(c.actor, c.body)),
  route('shuffle', 'Places every team that is not locked at random, or only the teams with no pit.', (p, c) => p.shuffle(c.actor, c.body)),
  route('place', 'Puts a team in a pit, or in a random free one.', (p, c) => p.place(c.actor, c.body)),
  route('swap', 'Two teams trade pits.', (p, c) => p.swap(c.actor, c.body)),
  route('remove', "Frees a team's pit.", (p, c) => p.remove(c.actor, c.body)),
  route('lock', 'Locks a team to its pit, or unlocks it.', (p, c) => p.lock(c.actor, c.body)),
];
