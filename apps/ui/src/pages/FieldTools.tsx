import { useEffect, useState } from 'react';
import { useDesk } from '../desk.js';
import { keyField, keyFields, keySettingsStore, keysPausedStore, setKeySettings } from '../lib/fieldKeys.js';
import { padLearnStore, padPageOpenStore, padStatusStore, padStatusWords, padTestStore } from '../lib/gamepad.js';
import { coreNow } from '../lib/coreClock.js';
import { useStore } from '../lib/store.js';
import { stampOf } from '../lib/time.js';
import { PageHeader } from '../shell/AdminGate.js';
import { KeyTable, useStopKeyLine, useStopLabel, useStopNow } from '../shell/FieldKeys.js';
import { Settle } from '../shell/Settle.js';
import { Callout, Card, Switch } from '../shell/pageKit.js';
import type { PageProps } from './index.js';
import './FieldTools.css';

/** Field tools: match keys, the desktop Stop All key, and a gamepad for Start and Load. */
export function FieldToolsPage({ state }: PageProps) {
  const settings = useStore(keySettingsStore);
  const fields = keyFields(state);
  const field = keyField(state, settings.fieldId);
  const line = useStopKeyLine();
  const label = useStopNow(state);
  const one = useStopLabel(state);
  return (
    <>
      <PageHeader title="Field tools" sub="Keys and buttons for the field. Check them before the first match." />
      <Card title="Keys and buttons">
        <Switch checked={settings.keysOn} label="Match keys on this computer" onChange={(v) => setKeySettings({ keysOn: v })} />
        <p className="hint">Keys work on every page, except while you type in a field or a dialog is open.</p>
        {fields.length > 1 ? (
          <label className="ft-row">
            <span className="label">Keys act on</span>
            <select className="select" value={field?.fieldId ?? ''} onChange={(e) => setKeySettings({ fieldId: e.target.value })}>
              {fields.map((f) => (
                <option key={f.fieldId} value={f.fieldId}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p>{field ? `Keys act on ${field.label}.` : 'Keys act on the first field once the event has one.'}</p>
        )}
        <KeyTable state={state} />
        <p>{line}</p>
      </Card>
      <Card title={`${label} key`}>
        <StopKeySection label={label} />
        <p className="hint">
          {label === 'Stop All'
            ? 'Always use the Stop All button at the top right first. A key is only an extra.'
            : `On this event the key is the same press as the ${label} button at the top right: it stops the match ${label === one ? 'clock' : 'clocks'} only. It does not stop robots.`}
        </p>
      </Card>
      <Card title="Gamepad or USB button box">
        <PadSection label={label} />
      </Card>
    </>
  );
}

const MODIFIER_CODES = new Set(['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'CapsLock', 'NumLock']);
const LEARN_TIMEOUT_MS = 10_000;

function timeWords(at: number, timeZone: string | undefined): string {
  // The desktop app counts by this computer's clock.
  return stampOf(at + coreNow() - Date.now(), timeZone);
}

/** Each step's buttons stand where the last step's stood: a second tap on Arm this key must not press Test again. */
function StopKeySection({ label }: { label: string }) {
  const bridge = typeof window === 'undefined' ? undefined : window.openarena?.desktop?.stopKey;
  const tz = useDesk().desk.event?.timeZone || undefined;
  const [snap, setSnap] = useState<OpenArenaStopKeySnapshot | null>(null);
  const [learning, setLearning] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const [last, setLast] = useState<OpenArenaStopKeyPress | null>(null);

  useEffect(() => {
    if (!bridge) return;
    void bridge.get().then(setSnap).catch(() => {});
    return bridge.onPressed((p) => setLast(p));
  }, [bridge]);

  // Learning: the next key press (not a modifier alone) goes to the desktop app, which checks it and registers it in test mode.
  useEffect(() => {
    if (!bridge || !learning) return;
    keysPausedStore.set(true);
    setQuiet(false);
    const timer = setTimeout(() => setQuiet(true), LEARN_TIMEOUT_MS);
    const onKey = (e: KeyboardEvent) => {
      if (MODIFIER_CODES.has(e.code)) return;
      e.preventDefault();
      e.stopPropagation();
      setLearning(false);
      setLast(null);
      void bridge.learn({ code: e.code, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey }).then(setSnap);
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', onKey, true);
      keysPausedStore.set(false);
    };
  }, [bridge, learning]);

  if (!bridge) return <Callout>{`Open OpenArena from the desktop app to set a ${label} key.`}</Callout>;
  if (!snap) return <p className="muted">{`Reading the ${label} key.`}</p>;

  const pickAnother = () => {
    // Free the old key first, so its press reaches this page instead of the hotkey.
    void bridge.off().then((s) => {
      setSnap(s);
      setLearning(true);
    });
  };

  if (learning) {
    return (
      <>
        <p>Press the key or USB button now. Use F13 to F24: most keyboards do not have them, so they do not collide with typing.</p>
        {quiet ? <Callout kind="warn">No key reached OpenArena. Another program may own that key.</Callout> : null}
        <Settle on={learning ? 'learning' : snap.state}>
          <div className="actions">
            <button type="button" className="btn" onClick={() => setLearning(false)}>
              Cancel
            </button>
          </div>
        </Settle>
      </>
    );
  }

  if (snap.state === 'testing' && snap.accelerator) {
    return (
      <>
        <p>
          Testing {snap.accelerator}. Press it, also with another window in front. Presses show here and do not send {`${label}.`}
        </p>
        {last && last.mode === 'test' ? (
          <p className="ft-press" role="status">
            Pressed at {timeWords(last.at, tz)}. OpenArena was {last.focused ? 'in front' : 'behind another window'}.
          </p>
        ) : null}
        <Settle on={learning ? 'learning' : snap.state}>
          <div className="actions">
            <button type="button" className="btn primary" onClick={() => void bridge.arm().then(setSnap)}>
              Arm this key
            </button>
            <button type="button" className="btn" onClick={pickAnother}>
              Pick another key
            </button>
            <button type="button" className="btn" onClick={() => void bridge.off().then(setSnap)}>
              Turn off
            </button>
          </div>
        </Settle>
      </>
    );
  }

  if (snap.state === 'armed' && snap.accelerator) {
    return (
      <>
        <p>
          <span className="badge ok">Armed</span> {snap.accelerator} sends {label} from anywhere on this computer, even when OpenArena is behind other windows or minimized. It does
          not work on the Windows lock screen.
        </p>
        {last && last.mode === 'armed' ? (
          <p className="ft-press" role="status">
            {timeWords(last.at, tz)}: {last.says}
          </p>
        ) : null}
        <Settle on={learning ? 'learning' : snap.state}>
          <div className="actions">
            <button type="button" className="btn" onClick={() => void bridge.test().then(setSnap)}>
              Test again
            </button>
            <button type="button" className="btn" onClick={() => void bridge.off().then(setSnap)}>
              Turn off
            </button>
          </div>
        </Settle>
      </>
    );
  }

  return (
    <>
      {snap.state === 'refused' && snap.says ? <Callout kind="warn">{snap.says}</Callout> : null}
      <p>{`No ${label} key is set. The ${label} button at the top right always works.`}</p>
      <Settle on={learning ? 'learning' : snap.state}>
        <div className="actions">
          <button type="button" className="btn primary" onClick={() => setLearning(true)}>
            {snap.state === 'refused' ? 'Pick another key' : 'Set a key'}
          </button>
        </div>
      </Settle>
    </>
  );
}

function PadSection({ label }: { label: string }) {
  const settings = useStore(keySettingsStore);
  const status = useStore(padStatusStore);
  const testing = useStore(padTestStore);
  const learning = useStore(padLearnStore);
  useEffect(() => {
    padPageOpenStore.set(true);
    return () => {
      padPageOpenStore.set(false);
      padTestStore.set(false);
      padLearnStore.set(null);
    };
  }, []);
  const pad = settings.pad && (!status.id || settings.pad.padId === status.id) ? settings.pad : null;
  const words = padStatusWords(status);
  const pressWords = (index: number) => (pad?.start === index ? 'Start (hold 1 s)' : pad?.loadNext === index ? 'Load the next match' : 'not mapped');
  const rows: Array<{ id: 'start' | 'loadNext'; label: string }> = [
    { id: 'start', label: 'Start (hold 1 s)' },
    { id: 'loadNext', label: 'Load the next match' },
  ];
  return (
    <>
      <p>
        <span className={`badge ${status.id && status.armed && status.focused ? 'ok' : status.id ? 'warn' : 'off'}`}>{words}</span>
        {status.id ? <span className="muted ft-device"> {status.id}</span> : null}
      </p>
      <div className="table-box">
        <table className="table">
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{r.label}</td>
                <td className="mono">{learning === r.id ? `Press the button for ${r.id === 'start' ? 'Start' : 'Load the next match'} now.` : pad && pad[r.id] !== null ? `Button ${pad[r.id]}` : 'Not set'}</td>
                <td className="ft-actions">
                  <button type="button" className="btn small" disabled={!status.id} onClick={() => padLearnStore.set(learning === r.id ? null : r.id)}>
                    {learning === r.id ? 'Cancel' : 'Set button'}
                  </button>
                  <button type="button" className="btn small" disabled={!pad || pad[r.id] === null} onClick={() => pad && setKeySettings({ pad: { ...pad, [r.id]: null } })}>
                    Clear
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Switch checked={testing} label="Input test: presses show here and do nothing" onChange={(v) => padTestStore.set(v)} />
      {testing && status.lastPress ? (
        <p className="ft-press" role="status">
          Button {status.lastPress.index} pressed: {pressWords(status.lastPress.index)}
        </p>
      ) : null}
      {settings.pad ? (
        <div className="actions">
          <button type="button" className="btn small" onClick={() => setKeySettings({ pad: null })}>
            Forget this gamepad
          </button>
        </div>
      ) : null}
      <Callout kind="warn">
        {`A gamepad works only while OpenArena is in front, so it cannot press ${label}. Use the ${label} button at the top right.${label === 'Stop All' ? ' Do not use a gamepad from the Driver Hub here.' : ''}`}
      </Callout>
    </>
  );
}
