/** The values an event sets for itself: match lengths, points, ranking bonuses, alliance size, rests, and breaks. Every change is checked here, whatever the page showed. */

import { eventValue, packWithRules, planChanges, settingRows, tightSays, type RuleChange, type SettingRow } from '@openarena/domain';
import { validatePack } from '@openarena/schemas';
import { asking } from '../answers.js';
import type { DeskKit } from './kit.js';
import { json, refuse, str, type Ctx } from './request.js';

const NO_REASON = 'WRITE WHY, IN 3 LETTERS OR MORE';

export function ruleRoutes(kit: DeskKit): void {
  const { deps, on, write, configChanged, setupChanged, needAdmin, needDesk, noEventOpen, stepUp } = kit;

  const rows = (): SettingRow[] | null => {
    const { settings, rules } = deps.state().event;
    const pack = deps.seasonPack();
    return settings && pack ? settingRows(pack, settings, rules, deps.state()) : null;
  };
  const answer = (ctx: Ctx, more: Record<string, unknown> = {}): void => json(ctx, 200, { ok: true, settings: rows(), rulesSeq: deps.state().event.rulesSeq ?? 0, ...more });

  on('GET', '/api/event/rules', (ctx) => {
    if (noEventOpen(ctx) || !needDesk(ctx)) return;
    if (!rows()) return refuse(ctx, 409, 'Finish the first-run wizard first. It picks the season.');
    answer(ctx);
  });

  /** Checks the list and saves all of it, or says why none of it was saved. */
  const save = async (ctx: Ctx, fix: boolean): Promise<void> => {
    if (noEventOpen(ctx)) return;
    // The pick clock is changed while selection runs, so the desk may do it. Everything else is the admin's.
    const keys: unknown[] = !fix && Array.isArray(ctx.body.changes) ? ctx.body.changes.map((c: { key?: unknown } | null) => c?.key) : [];
    const byDesk = keys.length > 0 && keys.every((k) => rows()?.find((r) => r.key === k)?.byDesk);
    if (!(byDesk && !ctx.session?.roles.includes('admin') ? needDesk(ctx) : needAdmin(ctx))) return;
    const by = ctx.session?.roles.includes('admin') ? 'admin' : 'desk';
    const wanted = (fix ? [ctx.body.change] : ctx.body.changes) as Array<{ key: string; value: unknown; from?: unknown }>;
    if (!Array.isArray(wanted) || wanted.length === 0 || wanted.length > 200 || wanted.some((w) => typeof w !== 'object' || w === null || typeof w.key !== 'string')) return refuse(ctx, 400, 'Send the settings to change.');
    /** Null once it has refused. Asked again after the code check, because a match may have been loaded while it ran. */
    const plan = () => {
      const now = rows();
      if (!now) {
        refuse(ctx, 409, 'Finish the first-run wizard first. It picks the season.');
        return null;
      }
      const p = planChanges(now, deps.state().event.rules, wanted, fix);
      if (p.ok) return p;
      refuse(ctx, 409, p.says, p.moved ? { code: 'settingsChanged' } : {});
      return null;
    };
    let p = plan();
    if (!p) return;
    const reason = str(ctx.body.reason, 200).trim();
    if (fix || p.needsCode) {
      if (fix && ctx.body.headRefereeAgreed !== true) return refuse(ctx, 409, 'ASK THE HEAD REFEREE FIRST, THEN PRESS THAT THEY AGREE');
      if (reason.length < 3) return refuse(ctx, 409, NO_REASON);
      if (!(await stepUp(ctx))) return;
      p = plan();
      if (!p) return;
    }
    const { settings, rules } = deps.state().event;
    const next: Record<string, number | string> = { ...rules };
    for (const { key, to } of p.rules) {
      if (to === null) delete next[key];
      else next[key] = to;
    }
    // The last check: the season these values make must be one every page can read.
    const { digest: _digest, ...made } = packWithRules(deps.seasonPack()!, next, p.event.eventTier ?? settings!.eventTier);
    const broken = validatePack(made);
    if (broken.length > 0) return refuse(ctx, 409, broken[0]!.message, { problems: broken.map((b) => b.message) });
    if (ctx.body.keepTimes !== true) {
      const tight = tightSays(deps.state(), packWithRules(deps.seasonPack()!, rules, settings!.eventTier), made);
      if (tight) return refuse(ctx, 409, tight, { ask: 'keepTimes' });
    }
    const follow = deps.watchRules();
    const before = new Map(rows()!.map((r) => [r.key, r.value]));
    const level = p.event.eventTier === undefined ? [] : [{ key: 'event.tier', from: eventValue('event.tier', settings!), to: p.event.eventTier }];
    if (Object.keys(p.event).length > 0) {
      const event = { ...deps.events.event!, ...p.event };
      const problems = deps.settingsProblems(event);
      if (problems.length > 0) return refuse(ctx, 400, problems[0]!, { problems });
      // A match may be loaded while the file is on its way to the disk.
      const since = await deps.events.saveEvent(event, () => {
        const now = rows();
        const again = now && planChanges(now, deps.state().event.rules, wanted, fix);
        return again && !again.ok ? [again.says] : deps.settingsProblems(event);
      });
      if (since.length > 0) return refuse(ctx, 409, since[0]!, { problems: since });
      configChanged('event', 'admin');
      setupChanged();
      // The level is saved with the event. The log is all that has the rest, so without it only a part is saved.
      const request = asking.getStore();
      if (p.rules.length > 0 && request) {
        request.fileFirst = false;
        request.saves.push(Promise.resolve());
      }
    }
    // A fix is always on record with its reason, also one of the event level, which is kept with the event.
    if (p.rules.length > 0 || (fix && level.length > 0)) write('desk.settings.applied', { changes: p.rules satisfies RuleChange[], ...(fix && level.length > 0 ? { event: level } : {}), byRole: by, ...(reason ? { reason } : {}), ...(fix ? { fix: true, headRefereeAgreed: true } : {}) }, 'private', by);
    follow(by);
    // Only what this save changed: a value that was so already is no change of this page, and not its to undo.
    const after = new Map(rows()!.map((r) => [r.key, r.value]));
    answer(ctx, { changed: wanted.map((w) => w.key).filter((k) => before.get(k) !== after.get(k)) });
  };

  on('POST', '/api/event/rules', (ctx) => save(ctx, false));
  on('POST', '/api/event/rules/fix', (ctx) => save(ctx, true));
}
