import { useEffect, useRef, useState } from 'react';
import type { OpenArenaState } from '@openarena/domain';
import { blocked, keySettingsStore, keysPausedStore, planAction, setKeySettings, type KeyAction } from '../lib/fieldKeys.js';
import { PadReader, padLearnStore, padPageOpenStore, padStatusStore, padTestStore } from '../lib/gamepad.js';
import { useStore } from '../lib/store.js';
import { notify } from './toast.js';

const PAD_POLL_MS = 50;

/**
 * Polls the gamepad every 50 ms (a timer, since animation frames stop while hidden), only while a pad is mapped or
 * the Field tools page is open. Start and Load go through the same rules as the keys. Returns the Start hold progress.
 */
export function usePad(runRef: { current: (a: KeyAction) => Promise<void> }, stateRef: { current: OpenArenaState }, keysOn: boolean): number | null {
  const settings = useStore(keySettingsStore);
  const pageOpen = useStore(padPageOpenStore);
  const [hold, setHold] = useState<number | null>(null);
  const reader = useRef(new PadReader());
  /** `stops` when the hold began: a stop since then ends the hold. */
  const heldFrom = useRef<string | undefined>(undefined);
  const active = Boolean(settings.pad) || pageOpen;
  useEffect(() => {
    if (!active || typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return;
    const tick = () => {
      const s = keySettingsStore.get();
      const pads = [...navigator.getGamepads()].filter((p): p is Gamepad => p != null && p.connected);
      const pad = (s.pad ? pads.find((p) => p.id === s.pad!.padId) : undefined) ?? (padLearnStore.get() || !s.pad ? pads[0] : undefined);
      const focused = document.hasFocus();
      if (!pad) {
        if (padStatusStore.get().id !== null) padStatusStore.set({ id: null, armed: false, focused, lastPress: null });
        setHold(null);
        return;
      }
      const now = Date.now();
      const map = s.pad && s.pad.padId === pad.id ? { start: s.pad.start, loadNext: s.pad.loadNext } : { start: null, loadNext: null };
      if (reader.current.holdProgress(now) !== null && stateRef.current.stops !== heldFrom.current) {
        reader.current.cancelHold();
        notify('A stop came while Start was held. Hold it again if the field is clear.', 'warn');
      }
      const testing = padTestStore.get();
      const learning = padLearnStore.get();
      const events = reader.current.step(
        pad.buttons.map((b) => b.pressed),
        now,
        focused,
        testing || learning ? { start: null, loadNext: null } : map,
      );
      let lastPress = padStatusStore.get().lastPress;
      for (const ev of events) {
        if (ev.t === 'press') {
          lastPress = { index: ev.index, at: now };
          if (learning) {
            const base = s.pad && s.pad.padId === pad.id ? s.pad : { padId: pad.id, start: null, loadNext: null };
            setKeySettings({ pad: { ...base, [learning]: ev.index } });
            padLearnStore.set(null);
          }
          continue;
        }
        const idle = !keysOn || keysPausedStore.get() || blocked(document);
        if (ev.t === 'loadNext' && !idle) void runRef.current('loadNext');
        else if (ev.t === 'startHold') {
          heldFrom.current = stateRef.current.stops;
          const plan = planAction('start', stateRef.current, s.fieldId);
          if (idle || 'refuse' in plan) {
            reader.current.cancelHold();
            if (!idle && 'refuse' in plan) notify(plan.refuse, 'warn');
          }
        } else if (ev.t === 'start' && !idle) void runRef.current('start');
        else if (ev.t === 'startCanceled') notify('Start canceled.', 'info');
      }
      const prev = padStatusStore.get();
      if (prev.id !== pad.id || prev.armed !== reader.current.armed || prev.focused !== focused || prev.lastPress !== lastPress) {
        padStatusStore.set({ id: pad.id, armed: reader.current.armed, focused, lastPress });
      }
      setHold(reader.current.holdProgress(now));
    };
    const timer = setInterval(tick, PAD_POLL_MS);
    return () => {
      clearInterval(timer);
      setHold(null);
    };
  }, [active, keysOn, runRef, stateRef]);
  return hold;
}
