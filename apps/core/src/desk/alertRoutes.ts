/** The emergency banner and status cards. */

import { EMERGENCY_KINDS, type EmergencyKind } from '@openarena/event-log';
import { CUSTOM_EMERGENCY_MAX, EMERGENCY_DEFAULT_TEXT, emergencyMessageProblem, matchName, robotsMayRun, says } from '@openarena/domain';
import type { DeskKit } from './kit.js';
import { json, refuse, str } from './request.js';

export function alertRoutes({ deps, on, write, needDesk }: DeskKit): void {
  /** The banner changed on every screen, but the log does not have it yet. */
  const notSaved = (id: 'emergency.raisedNotSaved' | 'emergency.clearedNotSaved') => (deps.unsaved() > 0 ? { saved: false, says: says(id) } : {});

  // Emergency is never gated on this computer: any plain browser here raises and clears it.
  // A second desk raises it too, also just after its sign-in ended.
  on('POST', '/api/emergency/raise', async (ctx) => {
    if (!ctx.loopback && !deps.secondDesk.mayStop(ctx.req) && !needDesk(ctx)) return;
    if (ctx.body.confirm !== true) return refuse(ctx, 400, says('emergency.confirmRaise'));
    const kind = ctx.body.kind as EmergencyKind;
    if (!EMERGENCY_KINDS.includes(kind)) return refuse(ctx, 400, 'Choose evacuate, shelter, medical, hold, or a custom message.');
    let message = str(ctx.body.message, 200).trim();
    if (!message && kind !== 'custom') message = EMERGENCY_DEFAULT_TEXT[kind];
    const problem = emergencyMessageProblem(kind, message);
    if (problem) return refuse(ctx, 400, problem);
    if (message.length > CUSTOM_EMERGENCY_MAX || /[\r\n]/.test(message)) return refuse(ctx, 400, `The banner is one line of at most ${CUSTOM_EMERGENCY_MAX} characters.`);
    const role = ctx.session?.role ?? 'desk';
    const ev = write('emergency.raised', { kind, message, raisedBy: role }, 'public', role, deps.appendSafety);
    // The banner never stops a match by itself, so the desk is told what still runs.
    const { matches, event } = deps.state();
    const running = Object.values(matches.byKey).filter((m) => robotsMayRun(m.state)).map((m) => `${matchName(m.match)} on ${event.settings?.fields.find((f) => f.fieldId === m.match.fieldId)?.label ?? `Field ${m.match.fieldId}`}`);
    await deps.safetySaved();
    json(ctx, 200, { ok: true, id: ev.id, ...(running.length > 0 ? { stillRunning: `Still running: ${running.join(', ')}. Press Stop All to stop.` } : {}), ...notSaved('emergency.raisedNotSaved') });
  });

  on('POST', '/api/emergency/clear', async (ctx) => {
    if (!ctx.loopback && !needDesk(ctx)) return;
    if (ctx.body.confirm !== true) return refuse(ctx, 400, says('emergency.confirmClear'));
    const current = deps.state().alerts.emergency;
    if (!current) return refuse(ctx, 409, says('emergency.noneUp'));
    // A newer banner is never taken down by a clear meant for the one before it. A clear that names none may be that.
    if (ctx.body.id !== current.eventId) return refuse(ctx, 409, says('emergency.otherUp'));
    const role = ctx.session?.role ?? 'desk';
    write('emergency.cleared', { kind: current.kind, clearedBy: role }, 'public', role, deps.appendSafety);
    await deps.safetySaved();
    json(ctx, 200, { ok: true, ...notSaved('emergency.clearedNotSaved') });
  });

  on('POST', '/api/status-card', (ctx) => {
    if (!needDesk(ctx)) return;
    const kind = str(ctx.body.kind, 30);
    if (!['fieldReset', 'technicalDelay', 'lunch', 'break', 'custom', 'cleared'].includes(kind)) return refuse(ctx, 400, 'Choose a status card.');
    const message = str(ctx.body.message, 200).trim();
    if (kind === 'custom' && !message) return refuse(ctx, 400, 'A custom card needs text.');
    if (message.length > 80) return refuse(ctx, 400, 'A status card is one line of at most 80 characters.');
    const returnAt = typeof ctx.body.returnAt === 'string' && !Number.isNaN(Date.parse(ctx.body.returnAt)) ? new Date(ctx.body.returnAt).toISOString() : null;
    const role = ctx.session?.role ?? 'desk';
    write('desk.status.card', { kind, message, returnAt: kind === 'cleared' ? null : returnAt }, 'public', role);
    json(ctx, 200, { ok: true });
  });
}
