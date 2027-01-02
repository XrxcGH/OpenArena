/** The emergency banner and status cards. */

import { EMERGENCY_KINDS, type EmergencyCleared, type EmergencyKind, type EmergencyRaised } from '@openarena/event-log';
import { CUSTOM_EMERGENCY_MAX, DELAY_CARDS, EMERGENCY_DEFAULT_TEXT, SHELTER_PLACE_MAX, emergencyMessageProblem, matchName, robotsMayRun, says, shelterText } from '@openarena/domain';
import type { DeskKit } from './kit.js';
import { json, refuse, str } from './request.js';

/** How many sent banners are remembered. */
const SENT_KEPT = 100;

type Banner = Omit<EmergencyRaised, 'press'> & { eventId: string };
/** The event of a sent banner, and the one that was up before it. */
interface Sent {
  eventId: string;
  before: Banner | null;
}

export function alertRoutes({ deps, on, write, needDesk }: DeskKit): void {
  /** The banner changed on every screen, but the log does not have it yet. */
  const notSaved = (id: 'emergency.raisedNotSaved' | 'emergency.clearedNotSaved') => (deps.unsaved() > 0 ? { saved: false, says: says(id) } : {});

  /**
   * The banners pages sent with an id, or null for one that was taken back or replaced on its way. A page sends copies
   * until one is answered, so a late one must not raise the banner again.
   */
  const sent = new Map<string, Sent | null>();
  const note = (id: string, what: Sent | null) => {
    sent.set(id, what);
    if (sent.size > SENT_KEPT) sent.delete(sent.keys().next().value!);
  };
  /** Banners that were taken back, by event, and what was up before each. */
  const gone = new Map<string, Banner | null>();
  const idsIn = (v: unknown): string[] => (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string' && x.length <= 100).slice(0, SENT_KEPT / 2);
  // Also those from before a restart.
  let was: Banner | null = null;
  for (const ev of deps.recent()) {
    if (ev.type === 'emergency.raised') {
      const { press, ...banner } = ev.data as unknown as EmergencyRaised;
      if (press !== undefined) note(press, { eventId: ev.id, before: was });
      was = { ...banner, eventId: ev.id };
    } else if (ev.type === 'emergency.cleared' && was?.kind === (ev.data as unknown as EmergencyCleared).kind) was = null;
  }

  // Emergency is never gated on this computer: any plain browser here raises and clears it.
  // A second desk raises it too, also just after its sign-in ended.
  on('POST', '/api/emergency/raise', async (ctx) => {
    if (!ctx.loopback && !deps.secondDesk.mayStop(ctx.req) && !needDesk(ctx)) return;
    if (ctx.body.takeBack !== undefined) {
      const ids = idsIn(ctx.body.takeBack);
      const up = deps.state().alerts.emergency;
      const role = ctx.session?.role ?? 'desk';
      for (const id of ids) {
        const own = sent.get(id);
        if (own) gone.set(own.eventId, own.before);
      }
      // A change that is taken back leaves the banner it changed, unless that one was taken back too.
      let left: Banner | null = up;
      while (left && gone.has(left.eventId)) left = gone.get(left.eventId) ?? null;
      if (up && !left) write('emergency.cleared', { kind: up.kind, clearedBy: role }, 'public', role, deps.appendSafety);
      else if (left && left.eventId !== up?.eventId) {
        const again = write('emergency.raised', { kind: left.kind, message: left.message, ...(left.place ? { place: left.place } : {}), raisedBy: left.raisedBy }, 'public', role, deps.appendSafety);
        // It is a new event now, and whoever sent it can still take it back.
        for (const own of sent.values()) if (own?.eventId === left.eventId) own.eventId = again.id;
      }
      for (const id of ids) note(id, null);
      await deps.safetySaved();
      return json(ctx, 200, { ok: true, up: deps.state().alerts.emergency !== null, ...notSaved('emergency.clearedNotSaved') });
    }
    if (ctx.body.confirm !== true) return refuse(ctx, 400, says('emergency.confirmRaise'));
    const kind = ctx.body.kind as EmergencyKind;
    if (!EMERGENCY_KINDS.includes(kind)) return refuse(ctx, 400, 'Choose evacuate, shelter, medical, hold, or a custom message.');
    let message = str(ctx.body.message, 200).trim();
    const storm = kind === 'shelter' && ctx.body.storm === true;
    // The place as it is now, also when the page that sent this still knows an older one.
    const known = str(ctx.body.place, SHELTER_PLACE_MAX).trim();
    const place = storm ? (deps.events.event ? str(deps.events.event.shelterPlace, SHELTER_PLACE_MAX) : known).replace(/\s+/g, ' ').trim() : '';
    if (storm && [EMERGENCY_DEFAULT_TEXT.shelter, shelterText(known)].includes(message)) message = '';
    if (place && !message) message = shelterText(place);
    if (!message && kind !== 'custom') message = EMERGENCY_DEFAULT_TEXT[kind];
    const problem = emergencyMessageProblem(kind, message);
    if (problem) return refuse(ctx, 400, problem);
    if (message.length > CUSTOM_EMERGENCY_MAX || /[\r\n]/.test(message)) return refuse(ctx, 400, `The banner is one line of at most ${CUSTOM_EMERGENCY_MAX} characters.`);
    const role = ctx.session?.role ?? 'desk';
    const [press] = idsIn([ctx.body.press]);
    let id = press === undefined ? null : (sent.get(press)?.eventId ?? null);
    if (press === undefined || !sent.has(press)) {
      const before = deps.state().alerts.emergency;
      const ev = write('emergency.raised', { kind, message, ...(place ? { place } : {}), raisedBy: role, ...(press === undefined ? {} : { press }) }, 'public', role, deps.appendSafety);
      id = ev.id;
      if (press !== undefined) note(press, { eventId: id, before });
    }
    // One that came up keeps its place, so taking this one back finds what was up before both.
    for (const old of idsIn(ctx.body.instead)) if (!sent.has(old)) note(old, null);
    // The banner never stops a match by itself, so the desk is told what still runs.
    const { matches, event } = deps.state();
    const running = Object.values(matches.byKey).filter((m) => robotsMayRun(m.state)).map((m) => `${matchName(m.match)} on ${event.settings?.fields.find((f) => f.fieldId === m.match.fieldId)?.label ?? `Field ${m.match.fieldId}`}`);
    await deps.safetySaved();
    // Only a copy can find it cleared or changed already. The place is the one on the banner that is up: it may be typed or removed since.
    const now = deps.state().alerts.emergency;
    const over = press !== undefined && id !== now?.eventId;
    const robot = over ? null : deps.robotAfterBanner();
    json(ctx, 200, { ok: true, id, ...(robot ? { robot } : {}), ...(storm && !over && !now?.place ? { noPlace: true } : {}), ...(over ? { over: true } : {}), ...(running.length > 0 ? { stillRunning: `Still running: ${running.join(', ')}. Press Stop All to stop, and tell every drive team.` } : {}), ...notSaved('emergency.raisedNotSaved') });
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
    // A delay is about a field: the one the desk names, the only one there is, or all of them.
    const delay = (DELAY_CARDS as readonly string[]).includes(kind);
    const fields = deps.events.event?.fields ?? [];
    const asked = str(ctx.body.fieldId, 40);
    if (delay && asked && !fields.some((f) => f.fieldId === asked)) return refuse(ctx, 400, 'Choose a field of this event, or all fields.');
    const fieldId = asked || (fields.length === 1 ? fields[0]!.fieldId : null);
    const role = ctx.session?.role ?? 'desk';
    write('desk.status.card', { kind, message, returnAt: kind === 'cleared' ? null : returnAt, ...(delay ? { fieldId } : {}) }, 'public', role);
    json(ctx, 200, { ok: true });
  });
}
