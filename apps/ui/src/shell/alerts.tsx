/** The emergency banner and status card: the strip under the event bar, and the dialogs that raise them. */

import { useContext, useEffect, useState } from 'react';
import { CUSTOM_EMERGENCY_MAX, CUSTOM_EMERGENCY_START, DELAY_CARDS, EMERGENCY_DEFAULT_TEXT, EMERGENCY_LABELS, STATUS_CARD_LABELS, emergencyWord, says, shelterText, type EmergencyKind, type OpenArenaState, type ScreenBreak, type ScreenSeen, type StatusCardKind, type StatusCardState } from '@openarena/domain';
import { DeskContext, post, useDesk } from '../desk.js';
import { bannerWaiting, raiseBanner, resumeBanner, takeBannerBack, type BannerAnswer } from '../lib/bannerSend.js';
import { coreNow } from '../lib/coreClock.js';
import { useStore } from '../lib/store.js';
import { eventNow, eventTimeToIso, timeOf } from '../lib/time.js';
import { Modal, Problems } from './Modal.js';
import { Settle } from './Settle.js';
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

/** Whom an emergency banner reaches. The front page and the test card show it too, but no crowd looks at them, and a crew tablet warns no crowd. */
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

/** A delay is asked about this long after the time it was to end. */
const STILL_DELAYED_MS = 10 * 60_000;

/** Whether the desk is asked if a delay still goes on: some time after it was to end, and when a planned break or a match has begun since. The card of one field ends with the start on that field, and a match on another says nothing about it. */
export function stillDelayed(card: StatusCardState, plannedBreak: ScreenBreak | null | undefined, nowMs: number, matches: ReadonlyArray<{ startedAt: string | null }> = []): boolean {
  if (!DELAY_CARDS.includes(card.kind)) return false;
  const raised = Date.parse(card.raisedAt);
  return nowMs - Date.parse(card.returnAt ?? '') >= STILL_DELAYED_MS || (plannedBreak != null && raised < plannedBreak.from) || (card.fieldId == null && matches.some((m) => Date.parse(m.startedAt ?? '') > raised));
}

export function EmergencyStrip({ state, onClear }: { state: OpenArenaState; onClear: () => void }) {
  const e = state.alerts.emergency;
  const card = state.alerts.statusCard;
  const { desk, toast } = useDesk();
  const tz = desk.event?.timeZone || undefined;
  const fields = state.event.settings?.fields ?? [];
  const on = card?.fieldId === undefined || fields.length < 2 ? '' : (fields.find((f) => f.fieldId === card.fieldId)?.label ?? 'All fields');
  const ask = card ? stillDelayed(card, desk.plannedBreak, coreNow(), Object.values(state.matches.byKey)) : false;
  const clearCard = async () => {
    const r = await post('/api/status-card', { kind: 'cleared' });
    toast(r.ok ? says('card.cleared') : r.says, r.ok ? 'ok' : 'err');
  };
  return (
    <>
      {e ? (
        <div className="desk-emergency" role="alert">
          <span className="kind">{emergencyWord(e)}</span>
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
          <span className={`badge ${ask ? 'warn' : 'info'}`}>{ask ? 'Still delayed?' : 'Status card'}</span>
          <span>
            {[STATUS_CARD_LABELS[card.kind], on, card.message, card.returnAt ? `Back at ${timeOf(card.returnAt, tz)}` : ''].filter(Boolean).map((part, i, all) => (i < all.length - 1 && !/[.!?]$/.test(part) ? `${part}.` : part)).join(' ')}
          </span>
          <button type="button" className="btn small" onClick={() => void clearCard()}>
            Clear card
          </button>
        </div>
      ) : null}
    </>
  );
}

/** What became of a banner that this page sent. */
function sayBanner(r: BannerAnswer | null, screens?: ReadonlyArray<Pick<ScreenSeen, 'kind'>>): void {
  if (!r) return;
  if (!r.ok) {
    notify(r.says, 'err');
    return;
  }
  if (r.saved === false) notify(String(r.says), 'warn');
  if (r.robot) notify(String(r.robot), 'warn');
  if (r.noPlace && !r.over) notify('No shelter place is typed. Tell people by voice where to go.', 'warn');
  if (r.back) notify(r.up ? 'That banner was taken back. Another one is up.' : 'The emergency banner was taken back.', r.up ? 'warn' : 'ok');
  else if (r.over) notify('The banner was up. Since then it was cleared or changed.', 'warn');
  else if (r.stillRunning) notify(String(r.stillRunning), 'warn');
  else if (r.saved !== false) {
    const reach = bannerReach(screens);
    notify(`The emergency banner is up. ${reach.says}`, reach.seen ? 'ok' : 'warn');
  }
}

/** Sends on what this window was sending when its page was loaded again. */
export function useBannerGoesOn(): void {
  useEffect(() => {
    void resumeBanner().then((r) => sayBanner(r));
  }, []);
}

/** Under the event bar while a banner that was sent here has no answer. It never moves Stop All. */
export function BannerWaiting() {
  const b = useStore(bannerWaiting);
  if (!b) return null;
  return (
    <div className="desk-emergency" role="alert">
      <span className="kind">{b.back ? 'Taking it back' : 'Not confirmed'}</span>
      <span className="desk-emergency-text">
        <span>{b.back ? 'The banner is not taken back yet. It can still come up.' : 'Tell people by voice now. The emergency banner may not be on the screens.'}</span>
        <span className="more">{`${emergencyWord(b)}: ${b.message} OpenArena keeps ${b.back ? 'trying' : 'sending it'}.`}</span>
      </span>
      {b.back ? null : (
        <Settle on={b.id}>
          <button type="button" className="btn" onClick={() => void takeBannerBack().then((r) => sayBanner(r))}>
            Take it back
          </button>
        </Settle>
      )}
    </div>
  );
}

const EMERGENCY_KINDS: EmergencyKind[] = ['evacuate', 'shelter', 'medical', 'hold', 'custom'];

/** Also on a second desk that was just signed out and loaded again: it knows nothing of the event then. */
export function EmergencyDialog({ mode, state, onClose, onClear }: { mode: 'raise' | 'clear'; state: OpenArenaState | null; onClose: () => void; /** To the question that clears the banner. Only while the core answers. */ onClear?: () => void }) {
  const desk = useContext(DeskContext)?.desk;
  const toast = notify;
  const e = state?.alerts.emergency;
  // With no answer from the core the last banner here may be cleared since: never say that it is up.
  const up = onClear ? e : null;
  const [kind, setKind] = useState<EmergencyKind>(e?.kind ?? 'hold');
  // Shelter asks what for: a storm sends people to the host's place, anything else keeps them where they are.
  // Its box holds only a text of the desk's own, so a change always takes the place typed now.
  const place = desk?.event?.shelterPlace?.trim() ?? '';
  const own = e?.kind !== 'shelter' || ![shelterText(e.place ?? ''), EMERGENCY_DEFAULT_TEXT.shelter].includes(e.message);
  const [text, setText] = useState<string>(!e ? EMERGENCY_DEFAULT_TEXT.hold : own ? e.message : '');
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const submit = async (storm = false) => {
    setBusy(true);
    if (mode === 'raise') {
      let open = true;
      const message = kind !== 'shelter' || text.trim() ? text : storm && place ? shelterText(place) : EMERGENCY_DEFAULT_TEXT.shelter;
      // With no answer yet the bar under the event bar takes over.
      const r = await raiseBanner({ kind, message, ...(storm ? { storm, ...(place ? { place } : {}) } : {}) }, () => {
        if (open) onClose();
        open = false;
      });
      if (open) setBusy(false);
      if (open && r && !r.ok) return setProblems([r.says]);
      sayBanner(r, desk?.screens);
      if (open) onClose();
      return;
    }
    const r = await post('/api/emergency/clear', { confirm: true, id: state?.alerts.emergency?.eventId });
    setBusy(false);
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    if (r.saved === false) toast(String(r.says), 'warn');
    else toast('The emergency banner is cleared.', 'ok');
    onClose();
  };
  if (mode === 'clear') {
    return (
      <Modal
        key="clear"
        title="Clear the emergency banner"
        first
        onClose={onClose}
        busy={busy}
        actions={
          <>
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              Keep it up
            </button>
            {/* The banner can change under this question: a press meant for the one before it never clears the new one. */}
            <Settle on={e?.eventId}>
              <button type="button" className="btn primary" onClick={() => void submit()} disabled={busy}>
                Yes, clear it
              </button>
            </Settle>
          </>
        }
      >
        <Problems items={problems} />
        {e ? (
          <p>
            <strong>{emergencyWord(e)}:</strong> {e.message}
          </p>
        ) : null}
        <p>{says('emergency.confirmClear')}</p>
      </Modal>
    );
  }
  return (
    <Modal
      title={up ? 'Change the emergency banner' : 'Raise the emergency banner'}
      asks="raise"
      first
      quick
      onClose={onClose}
      busy={busy}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          {up ? (
            <button type="button" className="btn" onClick={onClear} disabled={busy}>
              Clear it…
            </button>
          ) : null}
          {kind === 'shelter' ? (
            // No answer is picked beforehand: each of the two raises it.
            ([[true, 'Storm'], [false, 'Other']] as const).map(([storm, label]) => (
              <button key={label} type="button" className="btn warn" onClick={() => void submit(storm)} disabled={busy}>
                {`${up ? 'Change' : 'Raise'}: ${label}`}
              </button>
            ))
          ) : (
            <button type="button" className="btn warn" onClick={() => void submit()} disabled={busy}>
              {up ? 'Change banner' : 'Raise banner'}
            </button>
          )}
        </>
      }
    >
      <Problems items={problems} />
      {up ? (
        <p>
          Up now: <strong>{emergencyWord(up)}{up.place ? `, ${up.place}` : ''}</strong>. The new banner takes its place on every screen at once.
        </p>
      ) : (
        <p>{says(kind === 'shelter' ? 'emergency.confirmShelter' : 'emergency.confirmRaise')}</p>
      )}
      <div className="choice-list" role="radiogroup" aria-label="Kind of emergency">
        {EMERGENCY_KINDS.map((k) => (
          <label key={k} className={`choice${kind === k ? ' selected' : ''}`}>
            <input type="radio" name="emergency-kind" checked={kind === k} onChange={() => { setKind(k); setText(k === 'custom' ? CUSTOM_EMERGENCY_START : k === 'shelter' ? '' : EMERGENCY_DEFAULT_TEXT[k]); }} />
            <span>
              <strong>{EMERGENCY_LABELS[k]}</strong>
              <span className="why">{k === 'custom' ? `One line you type, at most ${CUSTOM_EMERGENCY_MAX} characters.` : EMERGENCY_DEFAULT_TEXT[k]}</span>
            </span>
          </label>
        ))}
      </div>
      {kind === 'shelter' ? <ShelterWhy place={place} known={Boolean(desk?.event)} /> : null}
      <div className="field-row" style={{ marginTop: 12 }}>
        <label htmlFor="emergency-text">{kind === 'shelter' ? 'Other text (optional)' : 'Text on the screens'}</label>
        {/* A new kind brings a new box. The custom one opens with its text selected, so typing replaces it. */}
        <input key={kind} id="emergency-text" className="input" maxLength={CUSTOM_EMERGENCY_MAX} value={text} autoFocus={kind === 'custom'} onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} />
      </div>
    </Modal>
  );
}

/** What the two buttons of Shelter say on every screen: only a storm sends people somewhere. `known` is false on a page that knows nothing of the event. */
export function ShelterWhy({ place, known }: { place: string; known: boolean }) {
  const why = place ? `Go to shelter: ${shelterText(place)}` : known ? 'No place typed, tell people by voice where to go.' : 'Every screen names the shelter place, if one is typed.';
  return (
    <div style={{ marginTop: 12 }}>
      <p>
        <strong>Storm:</strong> {why}
      </p>
      <p>
        <strong>Other:</strong> {EMERGENCY_DEFAULT_TEXT.shelter}
      </p>
    </div>
  );
}

/** What the status card dialog sends: the return time is a time later today on the event's clock, as the screens show it. */
export function statusCardRequest(kind: StatusCardKind, text: string, time: string, now: Date, timeZone: string | undefined, fieldId = ''): { body: { kind: StatusCardKind; message: string; returnAt: string | null; fieldId?: string } } | { problem: string } {
  let returnAt: string | null = null;
  if (time) {
    returnAt = eventTimeToIso(`${eventNow(timeZone, now).date}T${time}`, timeZone) ?? null;
    if (returnAt && Date.parse(returnAt) <= now.getTime()) return { problem: says('card.returnPassed') };
  }
  return { body: { kind, message: text.trim(), returnAt, ...(fieldId && DELAY_CARDS.includes(kind) ? { fieldId } : {}) } };
}

/** Lunch, a break, a delay, a field reset, or one line of the host's own, with an optional return time. */
export function StatusCardDialog({ onClose }: { onClose: () => void }) {
  const { desk, toast } = useDesk();
  const [kind, setKind] = useState<StatusCardKind>('lunch');
  const [text, setText] = useState('');
  const [time, setTime] = useState('');
  const fields = desk.event?.fields ?? [];
  const [fieldId, setFieldId] = useState('');
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const submit = async () => {
    const q = statusCardRequest(kind, text, time, new Date(coreNow()), desk.event?.timeZone || undefined, fieldId);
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
      {DELAY_CARDS.includes(kind) && fields.length > 1 ? (
        <div className="field-row">
          <label htmlFor="card-field">Where</label>
          <select id="card-field" className="select" value={fieldId} onChange={(e) => setFieldId(e.target.value)}>
            <option value="">All fields</option>
            {fields.map((f) => (
              <option key={f.fieldId} value={f.fieldId}>
                {f.label}
              </option>
            ))}
          </select>
        </div>
      ) : null}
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
