/** EMERGENCY calls from referee and scorer tablets: who called and from where, with a sound, until somebody at the desk answers. */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { matchShort, openCalls, type EmergencyCall, type OpenArenaState } from '@openarena/domain';
import { post, useDesk } from '../desk.js';
import { timeOf } from '../lib/time.js';
import { get } from '../pages/allinone/client.js';
import { startRinging } from './callSound.js';
import { useSettling } from './Settle.js';

/** Where a call came from: "RED NEAR (Ana), Field 1, Q12". */
export function callWords(call: EmergencyCall, name: string | null, state: OpenArenaState): string {
  const field = state.event?.settings?.fields.find((f) => f.fieldId === call.fieldId)?.label ?? (call.fieldId ? `Field ${call.fieldId}` : '');
  const match = call.matchKey ? state.matches.byKey[call.matchKey] : undefined;
  return [name ? `${call.label} (${name})` : call.label, field, match ? matchShort(match.match) : ''].filter(Boolean).join(', ');
}

export function CallStrip({ state }: { state: OpenArenaState }) {
  const { desk, toast } = useDesk();
  const calls = openCalls(state.calls);
  const [names, setNames] = useState<Record<string, string | null>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const ids = calls.map((c) => c.callId).join(' ');
  // The next call comes up where the answered one stood.
  const settling = useSettling(ids);
  useEffect(() => (ids ? startRinging() : undefined), [ids]);
  // The strip stands over every dialog, so dialogs start under it (--calls-h, used by .modal-backdrop).
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = strip.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const root = document.documentElement;
    const ro = new ResizeObserver(() => root.style.setProperty('--calls-h', `${el.offsetHeight}px`));
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty('--calls-h');
    };
  }, [calls.length === 0]);
  // Names are not in the state or the log.
  useEffect(() => {
    if (!ids) return;
    let gone = false;
    void get('/api/emergency/calls').then((r) => {
      const named = (r.calls ?? []) as Array<{ callId: string; name: string | null }>;
      if (!gone) setNames(Object.fromEntries(named.map((c) => [c.callId, c.name])));
    });
    return () => {
      gone = true;
    };
  }, [ids]);
  if (calls.length === 0) return null;
  const answer = async (callId: string) => {
    setBusy(callId);
    const r = await post('/api/emergency/answer', { callId });
    setBusy(null);
    if (!r.ok) toast(r.says, 'err');
  };
  return (
    <div ref={strip} className="desk-calls" role="alert">
      {calls.map((c) => (
        <div key={c.callId} className="desk-emergency desk-call">
          <span className="kind">Emergency call</span>
          <span>{callWords(c, names[c.callId] ?? null, state)}</span>
          <span className="desk-call-at">Called at {timeOf(c.at, desk.event?.timeZone || undefined)}. The match was not stopped.</span>
          <button type="button" className="btn" disabled={busy === c.callId} onClick={(e) => settling(e) || void answer(c.callId)}>
            Answer
          </button>
        </div>
      ))}
    </div>
  );
}
