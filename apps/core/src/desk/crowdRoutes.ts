/** The crowd features: the switches, which are saved, and the show buttons, which only live in memory (../crowd.ts). */

import { blankEvent, changeCrowd, isMark, type CrowdSettings } from '@openarena/domain';
import type { Pressed } from '../crowd.js';
import type { DeskKit } from './kit.js';
import type { Line } from '../folder.js';
import { json, refuse, type Ctx } from './request.js';

export const CROWD_SETTINGS = '/api/event/crowd';

/** Returns what runs before a change waits for its turn to be saved: what goes off leaves the screens now. False when it refused. */
export function crowdRoutes({ deps, on, needDesk, noEventOpen, configChanged, setupChanged }: DeskKit, eventFiles: Line): (ctx: Ctx) => boolean {
  const { crowd } = deps;

  on('GET', '/api/crowd', (ctx) => {
    if (needDesk(ctx)) json(ctx, 200, crowd.view());
  });

  const press = (path: string, run: (body: Record<string, unknown>) => Pressed) =>
    on('POST', `/api/crowd/${path}`, (ctx) => {
      if (noEventOpen(ctx) || !needDesk(ctx)) return;
      const r = run(ctx.body);
      if (!r.ok) return refuse(ctx, r.status, r.says);
      // A mark that this press ended. It is over on the screens, whatever the disk says. Its save waits for the one before it.
      if (r.save) void eventFiles.add(() => save(crowd.base())).then((problems) => problems.length === 0 && changed(ctx)).catch(() => undefined);
      json(ctx, 200, { ...r, view: crowd.view() });
    });
  press('show', (body) => crowd.show(body));
  press('keep', (body) => crowd.keep(body));
  press('match', (body) => crowd.showMatch(body));
  press('follow', (body) => crowd.follow(body));
  press('normal', () => crowd.normal());
  press('find', () => crowd.find());
  press('skip', () => crowd.skip());
  press('pin', () => crowd.pin());
  press('unpin', () => crowd.unpin());
  on('GET', '/api/crowd/strip', (ctx) => {
    if (needDesk(ctx)) json(ctx, 200, crowd.strip());
  });

  const save = (next: CrowdSettings): Promise<string[]> => deps.events.saveEvent({ ...(deps.events.event ?? blankEvent()), crowd: next });
  const changed = (ctx: Ctx): void => {
    configChanged('event', ctx.session?.role ?? 'desk');
    setupChanged();
  };

  on('POST', CROWD_SETTINGS, async (ctx) => {
    if (noEventOpen(ctx) || !needDesk(ctx)) return;
    const { change } = ctx.body;
    const mark = isMark(change);
    if (mark && !crowd.marked(ctx)) return refuse(ctx, 409, crowd.mark(ctx, change as Record<string, unknown>) ?? 'Try again.');
    // A mark is in the settings here already, with the time of its press.
    const r = mark ? { ok: true as const, next: crowd.base(), off: [] } : changeCrowd(crowd.base(), change);
    if (!r.ok) {
      crowd.settled(ctx, 'refused');
      return refuse(ctx, 400, r.says);
    }
    let problems: string[];
    try {
      problems = await save(r.next);
    } catch (err) {
      crowd.settled(ctx, 'notSaved');
      if (r.off.length === 0 && !mark) throw err;
      return refuse(ctx, 500, `${mark ? 'DONE' : 'OFF'} NOW, BUT NOT SAVED. ${(err as Error).message}`, { view: crowd.view() });
    }
    if (problems.length > 0) {
      crowd.settled(ctx, 'notSaved');
      return refuse(ctx, 409, problems[0]!, { problems });
    }
    try {
      changed(ctx);
    } finally {
      crowd.settled(ctx, 'saved');
    }
    json(ctx, 200, { ok: true, view: crowd.view() });
  });

  return (ctx) => {
    if (noEventOpen(ctx) || !needDesk(ctx)) return false;
    const change = ctx.body.change as Record<string, unknown>;
    if (isMark(change)) {
      const why = crowd.mark(ctx, change);
      if (why) refuse(ctx, 409, why);
      return why === null;
    }
    const r = changeCrowd(crowd.settings(), change);
    if (r.ok) crowd.switchedOff(ctx, r.off);
    const card = change?.card as { id?: string; off?: boolean; remove?: boolean } | undefined;
    if (r.ok && card?.id && (card.off || card.remove)) crowd.cardOff(card.id);
    return true;
  };
}
