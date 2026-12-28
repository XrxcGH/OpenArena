/** The crowd features: the switches, which are saved, and the show buttons, which only live in memory (../crowd.ts). */

import { blankEvent, changeCrowd } from '@openarena/domain';
import type { Pressed } from '../crowd.js';
import type { DeskKit } from './kit.js';
import { json, refuse, type Ctx } from './request.js';

export const CROWD_SETTINGS = '/api/event/crowd';

/** Returns what runs before a change waits for its turn to be saved: what goes off leaves the screens now. False when it refused. */
export function crowdRoutes({ deps, on, needDesk, noEventOpen, configChanged, setupChanged }: DeskKit): (ctx: Ctx) => boolean {
  const { crowd } = deps;

  on('GET', '/api/crowd', (ctx) => {
    if (needDesk(ctx)) json(ctx, 200, crowd.view());
  });

  const press = (path: string, run: (body: Record<string, unknown>) => Pressed) =>
    on('POST', `/api/crowd/${path}`, (ctx) => {
      if (noEventOpen(ctx) || !needDesk(ctx)) return;
      const r = run(ctx.body);
      if (!r.ok) return refuse(ctx, r.status, r.says);
      json(ctx, 200, { ...r, view: crowd.view() });
    });
  press('show', (body) => crowd.show(body));
  press('keep', (body) => crowd.keep(body));
  press('match', (body) => crowd.showMatch(body));
  press('follow', (body) => crowd.follow(body));
  press('normal', () => crowd.normal());
  press('find', () => crowd.find());

  on('POST', CROWD_SETTINGS, async (ctx) => {
    if (noEventOpen(ctx) || !needDesk(ctx)) return;
    const r = changeCrowd(crowd.base(), ctx.body.change);
    if (!r.ok) {
      crowd.settled(ctx, 'refused');
      return refuse(ctx, 400, r.says);
    }
    const event = deps.events.event ?? blankEvent();
    const role = ctx.session?.role ?? 'desk';
    let problems: string[];
    try {
      problems = await deps.events.saveEvent({ ...event, crowd: r.next });
    } catch (err) {
      crowd.settled(ctx, 'notSaved');
      if (r.off.length === 0) throw err;
      return refuse(ctx, 500, `OFF NOW, BUT NOT SAVED. ${(err as Error).message}`, { view: crowd.view() });
    }
    if (problems.length > 0) {
      crowd.settled(ctx, 'notSaved');
      return refuse(ctx, 409, problems[0]!, { problems });
    }
    try {
      configChanged('event', role);
      setupChanged();
    } finally {
      crowd.settled(ctx, 'saved');
    }
    json(ctx, 200, { ok: true, view: crowd.view() });
  });

  return (ctx) => {
    if (noEventOpen(ctx) || !needDesk(ctx)) return false;
    const r = changeCrowd(crowd.settings(), ctx.body.change);
    if (r.ok) crowd.switchedOff(ctx, r.off);
    return true;
  };
}
