import { useEffect, useState } from 'react';
import { matchName, message, says, updateWaitsFor, type OpenArenaState } from '@openarena/domain';
import { post, useDesk } from '../desk.js';
import { coreNow } from '../lib/coreClock.js';
import { startOf } from '../lib/time.js';
import { DialogStopAll } from './FieldKeys.js';
import { Modal, Problems } from './Modal.js';
import { Callout, Card, Switch } from './pageKit.js';

const STATE: Record<OpenArenaUpdateView['state'], { word: string; tone: 'off' | 'info' | 'ok' | 'warn' | 'err' }> = {
  notHere: { word: 'Install by hand', tone: 'off' },
  notChecked: { word: 'Not checked yet', tone: 'off' },
  checking: { word: 'Checking', tone: 'info' },
  upToDate: { word: 'Up to date', tone: 'ok' },
  available: { word: 'New version', tone: 'info' },
  loading: { word: 'Loading', tone: 'info' },
  ready: { word: 'Ready', tone: 'info' },
  waits: { word: 'Waits for the event to end', tone: 'warn' },
  failed: { word: 'Failed', tone: 'err' },
};

/** Says how to end the wait, for an event with matches nobody played. */
const OVER = 'An event is over a day after its last day, or a week after it when matches are left.';

/** It waits for a match without its post or for a tablet, not for an event. */
const otherWait = (v: OpenArenaUpdateView): boolean => v.state === 'waits' && v.waitsFor !== null && v.waitsFor !== says('update.event');

/** What the state means, in one or two sentences. */
export function updateWords(v: OpenArenaUpdateView): string | null {
  const next = `OpenArena ${v.newest}`;
  if (v.state === 'available') return `${next} is out. Press Load the update to download it.${v.byItself ? '' : ' Nothing installs until you say so.'}`;
  if (v.state === 'loading') return v.paused ? `The download of ${next} waits while a match is on the field.` : `${next} is loading in the background. It stops while a match is on the field.`;
  if (v.state === 'ready') return v.auto ? `${next} is loaded and checked. It installs by itself when you close OpenArena, and OpenArena then opens again.` : `${next} is loaded and checked. It installs when you press Update now.`;
  // With automatic updates off, closing the tablets and OpenArena installs nothing.
  if (!v.auto && v.waitsFor === says('update.tablets')) return `${next} is loaded and checked. ${message('update.tablets').what} Press Update now.`;
  if (otherWait(v)) return `${next} is loaded and checked. ${v.waitsFor}${v.auto ? '' : ' Or press Update now.'}`;
  if (v.state === 'waits') return v.auto ? `${next} is loaded and checked. An event is in progress, so it waits. After the event it installs when you close OpenArena. ${OVER}` : `${next} is loaded and checked. An event is in progress, so it waits until you press Update now.`;
  return null;
}

export interface UpdateActions {
  check(): void;
  load(): void;
  now(): void;
  whatsNew(): void;
  set(patch: { byItself?: boolean; betas?: boolean }): void;
}

/** The card itself. `blocked`: why no update may start now, or null. */
export function UpdateCardView({ view: v, blocked, act, now }: { view: OpenArenaUpdateView; blocked: string | null; act: UpdateActions; now: number }) {
  const { word: state, tone } = STATE[v.state];
  const word = otherWait(v) ? 'Waits' : state;
  const loaded = v.state === 'ready' || v.state === 'waits';
  const canLoad = v.state === 'available' || v.state === 'failed';
  const why = loaded ? blocked : canLoad ? null : v.state === 'loading' ? 'It is not loaded yet.' : 'There is no newer version to install.';
  const words = updateWords(v);
  return (
    <Card title="Updates" actions={<span className={`badge ${tone}`} role="status">{v.state === 'loading' && v.percent !== null ? (v.paused ? `Paused at ${v.percent}%` : `Loading ${v.percent}%`) : word}</span>}>
      <dl className="kv">
        <dt>This version</dt>
        <dd className="mono">{v.version}</dd>
        {v.state === 'notHere' ? null : (
          <>
            <dt>Newest version</dt>
            <dd className={v.newest || v.checkedAt ? 'mono' : undefined}>{v.newest ?? (v.checkedAt ? v.version : 'Not known yet')}</dd>
            <dt>Last checked</dt>
            <dd>{v.checkedAt ? startOf(v.checkedAt, undefined, now) : 'Not yet'}</dd>
          </>
        )}
      </dl>
      {words ? <p>{words}</p> : null}
      {v.says ? v.state === 'failed' ? <Callout kind="warn">{v.says}</Callout> : <p className="hint">{v.says}</p> : null}
      <div className="actions">
        {v.state === 'notHere' ? null : (
          <>
            <button type="button" className="btn" disabled={v.state === 'checking' || (v.state === 'loading' && !v.paused)} onClick={act.check}>
              Check now
            </button>
            <button type="button" className={`btn${v.state === 'ready' && !why ? ' primary' : ''}`} aria-disabled={why ? true : undefined} title={why ?? undefined} onClick={() => (why ? undefined : loaded ? act.now() : act.load())}>
              {canLoad ? 'Load the update' : 'Update now'}
            </button>
          </>
        )}
        <button type="button" className="btn" onClick={act.whatsNew}>
          {v.state === 'failed' ? 'Open the release page' : 'What is new'}
        </button>
      </div>
      {loaded && blocked ? <p className="hint">{blocked}</p> : null}
      {v.state === 'notHere' ? null : (
        <div className="col" style={{ gap: 'var(--space-2)', marginTop: 'var(--space-3)' }}>
          <Switch checked={v.byItself} label="Update by itself" onChange={(byItself) => act.set({ byItself })} />
          <Switch checked={v.betas} label="Also take betas" onChange={(betas) => act.set({ betas })} />
        </div>
      )}
    </Card>
  );
}

/** Settings, Updates. Only the OpenArena window can update; a browser says who does. */
export function UpdateCard({ state }: { state: OpenArenaState }) {
  const { desk, toast } = useDesk();
  const bridge = typeof window === 'undefined' ? undefined : window.openarena?.desktop?.updates;
  const [view, setView] = useState<OpenArenaUpdateView | null>(null);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!bridge) return;
    const show = (v: OpenArenaUpdateView | null) => (v ? setView(v) : undefined);
    void bridge.get().then(show);
    // The core's word on the event reaches the app every second, with no message of its own.
    const timer = setInterval(() => void bridge.get().then(show), 5000);
    const off = bridge.onChanged(show);
    return () => {
      clearInterval(timer);
      off();
    };
  }, [bridge]);

  if (!bridge)
    return (
      <Card title="Updates">
        <p>
          The event computer updates itself. This is OpenArena <span className="mono">{desk.version}</span>. To see or change updates, open Settings in the OpenArena window on the event computer.
        </p>
      </Card>
    );
  if (!view) return null;
  const onField = Object.values(state.matches.byKey).find((m) => m.state === 'loaded' || m.state === 'running');
  const blocked = onField ? updateWaitsFor(matchName(onField.match)) : state.alerts.emergency ? says('update.emergency') : null;
  return (
    <>
      <UpdateCardView
        view={view}
        blocked={blocked}
        now={coreNow()}
        act={{
          check: () => void bridge.check(),
          load: () => void bridge.load(),
          now: () => setAsking(true),
          whatsNew: () => void bridge.whatsNew(),
          // Asks for the admin code when nobody is signed in as the admin. The app asks the core once more.
          set: (patch) =>
            void post('/api/update/check', { settings: true }).then(async (allowed) => {
              if (!allowed.ok) return toast(allowed.says, 'warn');
              const v = await bridge.set(patch);
              if (v) setView(v);
            }),
        }}
      />
      {asking ? <UpdateQuestion version={view.newest ?? ''} inProgress={view.state === 'waits'} backsUp={view.backsUp} start={() => bridge.now()} onClose={() => setAsking(false)} onRefused={(text) => toast(text, 'warn')} /> : null}
    </>
  );
}

/** The question before an update stops OpenArena. The core checks the admin's sign-in, the field, and the banner once more. */
export function UpdateQuestion({ version, inProgress, backsUp, start, onClose, onRefused }: { version: string; inProgress: boolean; backsUp: boolean; start: () => Promise<{ ok: boolean; says?: string } | null>; onClose: () => void; onRefused: (text: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setProblem(null);
    // Asks for the admin code when nobody is signed in as the admin.
    const allowed = await post('/api/update/check', {});
    const r = allowed.ok ? await start() : allowed;
    if (r?.ok) return;
    setBusy(false);
    const text = r?.says ?? 'OpenArena did not update. Try again in a moment.';
    setProblem(text);
    onRefused(text);
  };
  return (
    <Modal
      title={`Update OpenArena to ${version} now?`}
      onClose={onClose}
      busy={busy}
      actions={
        <>
          <DialogStopAll />
          <span className="spacer" />
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Not now
          </button>
          <button type="button" className={`btn ${inProgress ? 'warn' : 'primary'}`} disabled={busy} onClick={() => void go()}>
            {busy ? 'Starting the update' : 'Yes, install it'}
          </button>
        </>
      }
    >
      {problem ? <Problems items={[problem]} /> : null}
      {inProgress ? <Callout kind="warn">An event is in progress. While OpenArena updates, no match can run, and no score can be entered.</Callout> : null}
      <p>OpenArena {backsUp ? 'backs up the open event, ' : ''}closes, installs the update, and opens again by itself. That takes about a minute. Every event stays as it is.</p>
      <p>Screens and tablets lose their connection until OpenArena is back. They then connect again by themselves.</p>
    </Modal>
  );
}
