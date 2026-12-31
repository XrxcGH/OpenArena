/** The strip of the autopilot, on every desk page above the status bar: what the main screen has, what comes next, and the way back. */

import { useRef, useState } from 'react';
import type { CrowdStrip } from '@openarena/domain';
import { post, useDesk } from '../desk.js';
import { useNow, usePoll } from '../pages/allinone/client.js';
import { stripOn, stripView, type StripPress } from '../pages/crowd/strip.js';
import { Settle } from './Settle.js';
import './autostrip.css';

const PRESS: Record<Exclude<StripPress, 'match' | 'delay' | 'keep'>, [string, object]> = {
  resume: ['/api/event/crowd', { change: { pause: false } }],
  pause: ['/api/event/crowd', { change: { pause: true } }],
  release: ['/api/event/crowd', { change: { hold: false } }],
  endCeremony: ['/api/event/crowd', { change: { ceremony: false } }],
  on: ['/api/event/crowd', { change: { autopilot: true } }],
  skip: ['/api/crowd/skip', {}],
};

/** The CROWD page opens its first part when it is there already. */
export const SCREENS_NOW = 'openarena-screens-now';

export function AutoStrip({ page, onScreens, onDelay }: { page: string; onScreens: () => void; onDelay: () => void }) {
  const { toast } = useDesk();
  const reply = usePoll('/api/crowd/strip', 1000) as (CrowdStrip & { ok: boolean; status: number }) | null;
  // One answer that never came takes no button away from under a finger.
  const last = useRef(reply);
  if (reply?.status !== 0) last.current = reply;
  const polled = last.current;
  const at = useNow();
  const [kept, setKept] = useState<ReadonlySet<number>>(new Set());
  const [busy, setBusy] = useState(false);
  if (!polled?.ok || !stripOn(polled, page)) return null;
  const s = polled;
  const view = stripView(s, at, kept);
  const send = async (path: string, body: object) => {
    setBusy(true);
    const r = await post(path, body);
    setBusy(false);
    if (!r.ok) toast(r.says ?? 'THAT DID NOT WORK', 'err');
  };
  const press = (id: StripPress) => {
    if (id === 'delay') return onDelay();
    if (id === 'keep') return setKept(new Set([...kept, s.held ?? s.paused ?? 0]));
    if (id === 'match') return void send('/api/crowd/match', { matchKey: s.waits!.matchKey });
    void send(...PRESS[id]);
  };
  return (
    <section className="autostrip" data-tone={view.tone} aria-label="Screens">
      <button type="button" className="as-on" title="Open SCREENS NOW" onClick={() => (onScreens(), window.dispatchEvent(new Event(SCREENS_NOW)))}>
        <small>ON NOW</small>
        <b>{view.on}</b>
      </button>
      <span role="status">{view.says}</span>
      {/* A button never comes up under a finger that is on its way to another one. */}
      <Settle on={view.buttons.map((b) => b.id).join()}>
        {view.buttons.map((b) => (
          <button key={b.id} type="button" className={b.go ? 'go' : undefined} disabled={busy} onClick={() => press(b.id)}>
            {b.name}
          </button>
        ))}
      </Settle>
      <button type="button" disabled={busy} onClick={() => void send('/api/crowd/normal', {})}>
        BACK TO NORMAL
      </button>
    </section>
  );
}
