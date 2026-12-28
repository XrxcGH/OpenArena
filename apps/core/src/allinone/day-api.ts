/** Day plan routes, spliced into API_ROUTES (allinone/api.ts). */

import { says } from '@openarena/domain';
import type { ApiRoute } from './api.js';
import type { Day } from './day.js';
import type { CommandResult } from './engine.js';

type Ctx = Parameters<ApiRoute['handle']>[1];

const route = (action: string, roles: ApiRoute['roles'], text: string, run: (day: Day, c: Ctx) => CommandResult | Promise<CommandResult>): ApiRoute => ({
  method: 'POST',
  path: `/api/day/${action}`,
  roles,
  signIn: roles[0]!,
  loopbackOnly: false,
  says: text,
  handle: async (d, c) => {
    if (!d.day) return { status: 409, body: { ok: false, says: says('aio.eventNotSetUp') } };
    const r = await run(d.day, c);
    if (r.ok) return { status: 200, body: { ok: true, seq: r.events[r.events.length - 1]?.seq ?? null, day: d.engine.state.schedule.day ?? null, ...(r.says ? { says: r.says } : {}) } };
    return { status: r.status, body: { ok: false, says: r.says, ...(r.problems ? { problems: r.problems } : {}), ...(r.code ? { code: r.code } : {}) } };
  },
});

export const DAY_API_ROUTES: readonly ApiRoute[] = [
  route('save', ['desk', 'admin'], 'Saves the day plan after a change.', (day, c) => day.save(c.actor, c.body)),
  route('schedule', ['admin'], 'Drafts the qualification schedule of the day plan.', (day, c) => day.schedule(c.actor, () => c.req.socket.destroyed)),
  route('publish', ['admin'], 'Publishes the schedule made from the day plan.', (day, c) => day.publish(c.actor, c.body)),
  route('times', ['desk', 'admin'], 'Publishes new match times on a late day. No match is dropped and none gets an earlier time.', (day, c) => day.times(c.actor, c.body)),
  route('break', ['desk', 'admin'], 'Starts a break now, makes the one that is on longer, or ends it.', (day, c) => day.pressBreak(c.actor, c.body)),
];
