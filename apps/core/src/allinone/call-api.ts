/**
 * EMERGENCY calls from referee and scorer tablets, spliced into API_ROUTES
 * (allinone/api.ts). A call acts before the log has it, like the emergency
 * banner, so a full disk never swallows one. The answer says when it is not saved
 * yet, and then the tablet sends it again. It stops nothing. A name comes
 * from the crew list when the desk reads the calls, never from the log.
 */

import { CALL_SAYS, openCalls, type EmergencyCall } from '@openarena/domain';
import type { ApiDeps, ApiRoute } from './api.js';
import { deviceRef } from './crew-access.js';

type Ctx = Parameters<ApiRoute['handle']>[1];
type Reply = Awaited<ReturnType<ApiRoute['handle']>>;

/** A call that waited longer than this for a link counts as pressed now. */
const LATE_MS = 3_600_000;

const refuse = (status: number, says: string): Reply => ({ status, body: { ok: false, says } });
const status = (call: EmergencyCall, saved = true): Reply => ({ status: 200, body: { ok: true, callId: call.callId, answered: call.answeredAt !== null, ...(saved ? {} : { saved: false }) } });

async function call(d: ApiDeps, c: Ctx): Promise<Reply> {
  const { callId } = c.body;
  if (typeof callId !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(callId)) return refuse(400, CALL_SAYS.badCall);
  const e = d.engine;
  const calls = e.state.calls ?? [];
  const who = e.callerOf(c.actor, c.body.stationId);
  const from = who.id ?? `device-${deviceRef(c.actor.device ?? c.actor.cookie ?? '')}`;
  // The same press again, or a second one before the desk answered.
  const known = calls.find((x) => x.callId === callId) ?? openCalls(calls).find((x) => x.from === from);
  if (known) return status(known, await d.safetySaved());
  const now = d.now();
  const ago = typeof c.body.agoMs === 'number' && c.body.agoMs > 0 && c.body.agoMs <= LATE_MS ? c.body.agoMs : 0;
  const byRole = c.actor.roles.find((r) => r === 'referee' || r === 'scorer') ?? 'official';
  e.writeCall('desk.emergency.called', { callId, from, label: who.label, fieldId: who.fieldId, matchKey: who.fieldId === null ? null : (e.state.matches.onField[who.fieldId] ?? null), pressedAt: new Date(now - ago).toISOString(), byRole }, byRole);
  const made = e.state.calls!.find((x) => x.callId === callId)!;
  return status(made, await d.safetySaved());
}

async function answer(d: ApiDeps, c: Ctx): Promise<Reply> {
  const found = d.engine.state.calls?.find((x) => x.callId === c.body.callId);
  if (!found) return refuse(404, CALL_SAYS.gone);
  // A second desk page answers the same call.
  if (found.answeredAt === null) d.engine.writeCall('desk.emergency.answered', { callId: found.callId, byRole: 'desk' }, 'desk');
  return { status: 200, body: { ok: true, ...((await d.safetySaved()) ? {} : { saved: false }) } };
}

export const CALL_API_ROUTES: readonly ApiRoute[] = [
  { method: 'POST', path: '/api/emergency/call', roles: ['scorer', 'referee', 'official'], loopbackOnly: false, says: 'A tablet calls the desk. It stops nothing.', handle: call },
  {
    method: 'GET',
    path: '/api/emergency/call',
    roles: ['scorer', 'referee', 'official'],
    loopbackOnly: false,
    says: 'Whether the desk answered one call.',
    handle: (d, c) => {
      const found = d.engine.state.calls?.find((x) => x.callId === c.url.searchParams.get('call'));
      return found ? status(found) : refuse(404, CALL_SAYS.gone);
    },
  },
  { method: 'GET', path: '/api/emergency/calls', roles: ['desk'], loopbackOnly: false, says: 'The calls nobody answered yet, with who called.', handle: (d) => ({ status: 200, body: { ok: true, calls: openCalls(d.engine.state.calls).map((x) => ({ ...x, name: d.engine.crew?.nameOf(x.from) ?? null })) } }) },
  { method: 'POST', path: '/api/emergency/answer', roles: ['desk'], loopbackOnly: false, says: 'The desk answers a call.', handle: answer },
];
