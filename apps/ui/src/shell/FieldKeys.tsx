/**
 * Match keys on the operator desk, mounted once in the shell: N, Ctrl+Enter,
 * Shift+A, and ? (lib/fieldKeys.ts holds the rules). Also the help dialog,
 * the abort confirm, and the toasts for the desktop Stop All key.
 *
 * None of this is a Stop All path. Stop All stays the button at the top
 * right, which never asks and never waits; every dialog here carries its own
 * Stop All button too, so a dialog never stands between the desk and it.
 */

import { useContext, useEffect, useRef, useState } from 'react';
import type { OpenArenaState } from '@openarena/domain';
import { DeskContext } from '../desk.js';
import { KEY_ROWS, ROBOT_ON_ABORT, actionForKey, blocked, isTypingTarget, keyField, keySettingsStore, keysPausedStore, matchName, planAction, setKeySettings, type KeyAction } from '../lib/fieldKeys.js';
import { PadReader, padLearnStore, padPageOpenStore, padStatusStore, padTestStore } from '../lib/gamepad.js';
import { STOP_MATCH_DONE, STOP_MATCH_LABEL, STOP_MATCH_SAYS, robotUiShown } from '../lib/program.js';
import { useStore } from '../lib/store.js';
import { post } from '../pages/allinone/client.js';
import { stopAll } from '../pages/robotApi.js';
import { Modal } from './Modal.js';
import { notify } from './toast.js';
import './FieldKeys.css';

/** The window event the Help menu sends to open the keys dialog. */
export const KEYS_HELP_EVENT = 'openarena:keys-help';

/** True when this event shows robot control (so its stop is Stop All); with no desk yet, it is. */
export function useRobotUi(state?: Pick<OpenArenaState, 'robot'> | null): boolean {
  const ctx = useContext(DeskContext);
  return ctx ? robotUiShown(ctx.desk, state) : true;
}

/** The stop button's label on this event: Stop All, or Stop match when robot control is not offered (FRC). */
export function useStopLabel(state?: Pick<OpenArenaState, 'robot'> | null): string {
  return useRobotUi(state) ? 'Stop All' : STOP_MATCH_LABEL;
}

/**
 * Stop All inside a dialog: the same call as the event bar's button, with no confirm. A dialog covers the event
 * bar, so every dialog carries its own: never gated, never confirmed, and never disabled while the dialog is busy.
 * A program with no robot control (FRC) labels it as the event bar does: Stop match, the same press.
 */
export function DialogStopAll({ state }: { state?: Pick<OpenArenaState, 'robot'> | null } = {}) {
  const robotUi = useRobotUi(state);
  return (
    <button
      type="button"
      className="btn stop"
      {...(robotUi ? {} : { title: STOP_MATCH_SAYS })}
      onClick={() =>
        void stopAll().then((r) => {
          if (r.refused.length > 0) for (const why of r.refused) notify(why, 'err');
          else notify(robotUi ? r.says : STOP_MATCH_DONE, 'info');
        })
      }
    >
      <span aria-hidden="true">✕</span> {robotUi ? 'Stop All' : STOP_MATCH_LABEL}
    </button>
  );
}

/** The Stop All key line, from the desktop app. In a browser there is no key. */
export function useStopKeyLine(open = true): string {
  const label = useStopLabel();
  const [armed, setArmed] = useState<string | null>(null);
  useEffect(() => {
    const bridge = typeof window === 'undefined' ? undefined : window.openarena?.desktop?.stopKey;
    if (!open || !bridge) return;
    let cancelled = false;
    void bridge
      .get()
      .then((s) => {
        if (!cancelled && s.state === 'armed' && s.accelerator) setArmed(s.accelerator);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);
  return armed ? `${label}: ${armed}, the desk key, armed. The ${label} button at the top right always works too.` : `${label}: no key. Use the ${label} button at the top right.`;
}

/** The key table, shared by the help dialog and the Field tools page. */
export function KeyTable({ state }: { state?: Pick<OpenArenaState, 'robot'> | null } = {}) {
  // With no robot control (FRC), there is no Stop All to point to from the abort row.
  const robotUi = useRobotUi(state);
  return (
    <div className="table-box">
      <table className="table">
        <thead>
          <tr>
            <th>Key</th>
            <th>What it does</th>
            <th>When</th>
          </tr>
        </thead>
        <tbody>
          {KEY_ROWS.map((r) => (
            <tr key={r.key}>
              <td>
                <kbd className="kbd">{r.key}</kbd>
              </td>
              <td>{r.does}</td>
              <td>{!robotUi && r.key === 'Shift+A' ? 'Asks first.' : r.when}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function HelpDialog({ state, onClose }: { state: OpenArenaState; onClose: () => void }) {
  const line = useStopKeyLine();
  return (
    <Modal
      title="Keys and buttons"
      wide
      onClose={onClose}
      actions={
        <>
          <DialogStopAll state={state} />
          <span className="spacer" />
          <button type="button" className="btn primary" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      <KeyTable state={state} />
      <p>{line}</p>
      <p className="hint">Keys work on every page, except while you type in a field or a dialog is open. Turn them off on the Field tools page.</p>
    </Modal>
  );
}

interface AbortAsk {
  matchKey: string;
  name: string;
}

function AbortDialog({ ask, state, onClose }: { ask: AbortAsk; state: OpenArenaState; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const robotUi = useRobotUi(state);
  const abort = async () => {
    // Robot control may have come on while the dialog was open: then Stop All is the only stop.
    if (state.robot.setting.value !== 'off') {
      notify(ROBOT_ON_ABORT, 'warn');
      return onClose();
    }
    setBusy(true);
    const r = await post('/api/match/abort', { matchKey: ask.matchKey });
    setBusy(false);
    if (r.ok) notify(`${ask.name} aborted.`, 'ok');
    else if (r.signIn === 'official') notify('Abort needs the Official code. Use Abort on Matches to sign in as Official.', 'err');
    else notify(r.says ?? 'OpenArena refused the abort.', 'err');
    onClose();
  };
  return (
    <Modal
      title={`Abort ${ask.name}?`}
      onClose={onClose}
      busy={busy}
      actions={
        <>
          <DialogStopAll state={state} />
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Keep running
          </button>
          <button type="button" className="btn abort" onClick={() => void abort()} disabled={busy}>
            Abort match
          </button>
        </>
      }
    >
      <p>
        The match clock stops on every screen and the abort sound plays. An Official then picks replay or score what was played.{' '}
        {robotUi ? 'Abort does not send STOP to robots. Use Stop All for that.' : 'OpenArena does not stop robots: drive teams disable their own robots at their Driver Stations.'}
      </p>
    </Modal>
  );
}

/** The key listener, the dialogs, and the desk key toasts. Mounted once, inside the desk shell. */
export function FieldKeys({ state }: { state: OpenArenaState }) {
  const settings = useStore(keySettingsStore);
  const [help, setHelp] = useState(false);
  const [ask, setAsk] = useState<AbortAsk | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const busy = useRef(false);

  const run = async (action: KeyAction) => {
    const plan = planAction(action, stateRef.current, keySettingsStore.get().fieldId);
    if ('help' in plan) return setHelp(true);
    if ('refuse' in plan) return void notify(plan.refuse, 'warn');
    if ('confirmAbort' in plan) return setAsk({ matchKey: plan.confirmAbort, name: plan.name });
    if (busy.current) return;
    busy.current = true;
    const r = await post(plan.post, plan.body);
    busy.current = false;
    if (r.ok) notify(plan.done, 'ok');
    else notify(r.says ?? 'OpenArena refused that.', 'err');
  };
  const runRef = useRef(run);
  runRef.current = run;

  useEffect(() => {
    if (!settings.keysOn) return;
    const onKey = (e: KeyboardEvent) => {
      if (keysPausedStore.get()) return;
      const action = actionForKey(e);
      if (!action) return;
      if (isTypingTarget(document.activeElement as HTMLElement | null) || isTypingTarget(e.target as HTMLElement | null)) return;
      if (blocked(document)) return;
      e.preventDefault();
      e.stopPropagation();
      void runRef.current(action);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [settings.keysOn]);

  useEffect(() => {
    const open = () => setHelp(true);
    window.addEventListener(KEYS_HELP_EVENT, open);
    return () => window.removeEventListener(KEYS_HELP_EVENT, open);
  }, []);

  // The desktop Stop All key's result. Test presses show on the Field tools page only.
  useEffect(() => {
    const bridge = window.openarena?.desktop?.stopKey;
    if (!bridge) return;
    return bridge.onPressed((p) => {
      if (p.mode === 'armed') notify(p.says, p.ok ? 'info' : 'err');
    });
  }, []);

  const hold = usePad(runRef, stateRef, settings.keysOn);
  const holdName = (() => {
    const f = keyField(state, settings.fieldId);
    const k = f ? state.matches.onField[f.fieldId] : null;
    const r = k ? state.matches.byKey[k] : undefined;
    return r ? matchName(r) : 'the match';
  })();

  return (
    <>
      {hold !== null ? (
        <div className="pad-hold" role="status">
          <span>Keep holding to start {holdName}</span>
          <span className="pad-hold-bar" aria-hidden="true">
            <span style={{ width: `${Math.round(hold * 100)}%` }} />
          </span>
        </div>
      ) : null}
      {help ? <HelpDialog state={state} onClose={() => setHelp(false)} /> : null}
      {ask ? <AbortDialog ask={ask} state={state} onClose={() => setAsk(null)} /> : null}
    </>
  );
}

const PAD_POLL_MS = 50;

/**
 * Polls the gamepad every 50 ms (a timer, since animation frames stop while hidden), only while a pad is mapped or
 * the Field tools page is open. Start and Load go through the same rules as the keys. Returns the Start hold progress.
 */
function usePad(runRef: { current: (a: KeyAction) => Promise<void> }, stateRef: { current: OpenArenaState }, keysOn: boolean): number | null {
  const settings = useStore(keySettingsStore);
  const pageOpen = useStore(padPageOpenStore);
  const [hold, setHold] = useState<number | null>(null);
  const reader = useRef(new PadReader());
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
