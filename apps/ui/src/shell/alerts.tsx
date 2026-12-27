/** The emergency banner and status card: the strip under the event bar, and the dialogs that raise them. */

import { useContext, useState } from 'react';
import { CUSTOM_EMERGENCY_MAX, CUSTOM_EMERGENCY_START, EMERGENCY_DEFAULT_TEXT, EMERGENCY_LABELS, STATUS_CARD_LABELS, says, type EmergencyKind, type OpenArenaState, type ScreenSeen, type StatusCardKind } from '@openarena/domain';
import { DeskContext, post, useDesk } from '../desk.js';
import { coreNow } from '../lib/coreClock.js';
import { eventNow, eventTimeToIso, timeOf } from '../lib/time.js';
import { Modal, Problems } from './Modal.js';
import { notify } from './toast.js';

const PUBLIC_SCREENS: ReadonlyArray<ScreenSeen['kind']> = ['display', 'pit', 'timer'];
const TABLETS: ReadonlyArray<ScreenSeen['kind']> = ['score', 'ref'];

/** The screens the public sees and the crew's tablets, counted apart. Null before the core said. */
export function screenCounts(screens: ReadonlyArray<Pick<ScreenSeen, 'kind'>> | undefined): { screens: number; tablets: number } | null {
  if (!screens) return null;
  const count = (kinds: ReadonlyArray<ScreenSeen['kind']>) => screens.filter((s) => kinds.includes(s.kind)).length;
  return { screens: count(PUBLIC_SCREENS), tablets: count(TABLETS) };
}

/** While the core does not answer, for example because the disk hangs: what the page shows is old, and a press may wait. */
export function NotAnswering({ since, timeZone }: { since: number; timeZone?: string }) {
  return (
    <div className="desk-emergency" role="alert">
      <span className="kind">OpenArena is not answering</span>
      <span className="desk-emergency-text">
        <span>If a robot must stop, stop it by hand now.</span>
        <span className="more">{`This page shows how things were at ${timeOf(new Date(since), timeZone)}. Nothing you press is confirmed.`}</span>
      </span>
    </div>
  );
}

/** Where an emergency banner shows. The front page and the test card do not show it, and a crew tablet warns no crowd. */
export function bannerReach(screens: ReadonlyArray<Pick<ScreenSeen, 'kind'>> | undefined): { says: string; seen: boolean } {
  if (!screens) return { says: 'Sent to the connected screens.', seen: true };
  const count = (kinds: ReadonlyArray<ScreenSeen['kind']>, one: string) => {
    const n = screens.filter((s) => kinds.includes(s.kind)).length;
    return n === 0 ? '' : `${n} ${one}${n === 1 ? '' : 's'}`;
  };
  const inPublic = count(PUBLIC_SCREENS, 'public screen');
  const sent = [inPublic, count(TABLETS, 'tablet')].filter(Boolean).join(' and ');
  return { says: [inPublic ? '' : 'No public screen is connected. Tell people yourself.', sent && `Sent to ${sent}.`].filter(Boolean).join(' '), seen: inPublic !== '' };
}

export function EmergencyStrip({ state, onClear }: { state: OpenArenaState; onClear: () => void }) {
  const e = state.alerts.emergency;
  const card = state.alerts.statusCard;
  const { desk, toast } = useDesk();
  const tz = desk.event?.timeZone || undefined;
  const clearCard = async () => {
    const r = await post('/api/status-card', { kind: 'cleared' });
    toast(r.ok ? says('card.cleared') : r.says, r.ok ? 'ok' : 'err');
  };
  return (
    <>
      {e ? (
        <div className="desk-emergency" role="alert">
          <span className="kind">{EMERGENCY_LABELS[e.kind]}</span>
          <span className="desk-emergency-text">
            <span>{e.message}</span>
            <span className="more">{bannerReach(desk.screens).says} Up since {timeOf(e.raisedAt, tz)}.</span>
          </span>
          <button type="button" className="btn" onClick={onClear}>
            Clear banner
          </button>
        </div>
      ) : null}
      {desk.health?.unsaved ? (
        <div className="desk-status-card" role="alert">
          <span className="badge err">Not saved</span>
          <span>{says(desk.health.unsavedKept === false ? 'log.restartLoses' : 'log.safetyNotSaved')}</span>
        </div>
      ) : null}
      {card ? (
        <div className="desk-status-card" role="status">
          <span className="badge info">Status card</span>
          <span>
            {[STATUS_CARD_LABELS[card.kind], card.message, card.returnAt ? `Back at ${timeOf(card.returnAt, tz)}` : ''].filter(Boolean).map((part, i, all) => (i < all.length - 1 && !/[.!?]$/.test(part) ? `${part}.` : part)).join(' ')}
          </span>
          <button type="button" className="btn small" onClick={() => void clearCard()}>
            Clear card
          </button>
        </div>
      ) : null}
    </>
  );
}

const EMERGENCY_KINDS: EmergencyKind[] = ['evacuate', 'shelter', 'medical', 'hold', 'custom'];

/** Also on a second desk that was just signed out and loaded again: it knows nothing of the event then. */
export function EmergencyDialog({ mode, state, onClose }: { mode: 'raise' | 'clear'; state: OpenArenaState | null; onClose: () => void }) {
  const desk = useContext(DeskContext)?.desk;
  const toast = notify;
  const [kind, setKind] = useState<EmergencyKind>('hold');
  const [text, setText] = useState<string>(EMERGENCY_DEFAULT_TEXT.hold);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const submit = async () => {
    setBusy(true);
    const r = mode === 'raise' ? await post('/api/emergency/raise', { kind, message: text, confirm: true }) : await post('/api/emergency/clear', { confirm: true, id: state?.alerts.emergency?.eventId });
    setBusy(false);
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    if (r.saved === false) toast(String(r.says), 'warn');
    if (r.stillRunning) toast(String(r.stillRunning), 'warn');
    else if (r.saved !== false) {
      const reach = bannerReach(desk?.screens);
      toast(mode === 'raise' ? `The emergency banner is up. ${reach.says}` : 'The emergency banner is cleared.', mode === 'raise' && !reach.seen ? 'warn' : 'ok');
    }
    onClose();
  };
  if (mode === 'clear') {
    const e = state?.alerts.emergency;
    return (
      <Modal
        title="Clear the emergency banner"
        onClose={onClose}
        busy={busy}
        actions={
          <>
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              Keep it up
            </button>
            <button type="button" className="btn primary" onClick={() => void submit()} disabled={busy}>
              Yes, clear it
            </button>
          </>
        }
      >
        <Problems items={problems} />
        {e ? (
          <p>
            <strong>{EMERGENCY_LABELS[e.kind]}:</strong> {e.message}
          </p>
        ) : null}
        <p>{says('emergency.confirmClear')}</p>
      </Modal>
    );
  }
  return (
    <Modal
      title="Raise the emergency banner"
      onClose={onClose}
      busy={busy}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn warn" onClick={() => void submit()} disabled={busy}>
            Raise banner
          </button>
        </>
      }
    >
      <Problems items={problems} />
      <p>{says('emergency.confirmRaise')}</p>
      <div className="choice-list" role="radiogroup" aria-label="Kind of emergency">
        {EMERGENCY_KINDS.map((k) => (
          <label key={k} className={`choice${kind === k ? ' selected' : ''}`}>
            <input type="radio" name="emergency-kind" checked={kind === k} onChange={() => { setKind(k); setText(k === 'custom' ? CUSTOM_EMERGENCY_START : EMERGENCY_DEFAULT_TEXT[k]); }} />
            <span>
              <strong>{EMERGENCY_LABELS[k]}</strong>
              <span className="why">{k === 'custom' ? `One line you type, at most ${CUSTOM_EMERGENCY_MAX} characters.` : EMERGENCY_DEFAULT_TEXT[k]}</span>
            </span>
          </label>
        ))}
      </div>
      <div className="field-row" style={{ marginTop: 12 }}>
        <label htmlFor="emergency-text">Text on the screens</label>
        {/* A new kind brings a new box. The custom one opens with its text selected, so typing replaces it. */}
        <input key={kind} id="emergency-text" className="input" maxLength={CUSTOM_EMERGENCY_MAX} value={text} autoFocus={kind === 'custom'} onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} />
      </div>
    </Modal>
  );
}

/** What the status card dialog sends: the return time is a time later today on the event's clock, as the screens show it. */
export function statusCardRequest(kind: StatusCardKind, text: string, time: string, now: Date, timeZone: string | undefined): { body: { kind: StatusCardKind; message: string; returnAt: string | null } } | { problem: string } {
  let returnAt: string | null = null;
  if (time) {
    returnAt = eventTimeToIso(`${eventNow(timeZone, now).date}T${time}`, timeZone) ?? null;
    if (returnAt && Date.parse(returnAt) <= now.getTime()) return { problem: says('card.returnPassed') };
  }
  return { body: { kind, message: text.trim(), returnAt } };
}

/** Lunch, a break, a delay, a field reset, or one line of the host's own, with an optional return time. */
export function StatusCardDialog({ onClose }: { onClose: () => void }) {
  const { desk, toast } = useDesk();
  const [kind, setKind] = useState<StatusCardKind>('lunch');
  const [text, setText] = useState('');
  const [time, setTime] = useState('');
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const submit = async () => {
    const q = statusCardRequest(kind, text, time, new Date(coreNow()), desk.event?.timeZone || undefined);
    if ('problem' in q) return setProblems([q.problem]);
    setBusy(true);
    const r = await post('/api/status-card', q.body);
    setBusy(false);
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    toast(says('card.up'), 'ok');
    onClose();
  };
  return (
    <Modal
      title="Show a status card"
      onClose={onClose}
      busy={busy}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn primary" onClick={() => void submit()} disabled={busy}>
            Show card
          </button>
        </>
      }
    >
      <Problems items={problems} />
      <div className="field-row">
        <label htmlFor="card-kind">Kind</label>
        <select id="card-kind" className="select" value={kind} onChange={(e) => setKind(e.target.value as StatusCardKind)}>
          {(Object.keys(STATUS_CARD_LABELS) as StatusCardKind[]).map((k) => (
            <option key={k} value={k}>
              {STATUS_CARD_LABELS[k]}
            </option>
          ))}
        </select>
      </div>
      <div className="field-row">
        <label htmlFor="card-text">{kind === 'custom' ? 'Text on screens (one line)' : 'Text on screens (one line, optional)'}</label>
        <input id="card-text" className="input" maxLength={80} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      <div className="field-row">
        <label htmlFor="card-time">Back at (optional)</label>
        <input id="card-time" className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
      </div>
    </Modal>
  );
}
