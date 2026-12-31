import { useState } from 'react';
import { HOST_KIND_LABELS, modeBadge, modeSwitchEffects, modeSwitchRefusal, says, settingLock, type StoredEvent } from '@openarena/domain';
import type { FieldMode } from '@openarena/event-log';
import { post, useDesk } from '../desk.js';
import { fieldSystemLabel } from '../lib/labels.js';
import { AdminGate, PageHeader } from '../shell/AdminGate.js';
import { Modal, Problems } from '../shell/Modal.js';
import { Callout, Card } from '../shell/pageKit.js';
import { Settle } from '../shell/Settle.js';
import { Icon } from '../shell/icons.js';
import { EventFields, LinkedNotice } from '../wizard/Wizard.js';
import { AreaPage, Footer, Hub, publishedEach, ResetDialog, type PageId } from './event/EventSettingsPages.js';
import { useRules } from './event/rules.js';
import './event/event.css';
import type { PageProps } from './index.js';

const TITLES: Record<PageId, string> = { details: 'Event details', times: 'Match times', scoring: 'Scoring', alliances: 'Alliances', schedule: 'Schedule', playoffs: 'Playoffs', screens: 'Screens', system: 'Field system' };

/** Everything that belongs to this one event. The first page names each part and what was changed in it. */
export function EventPage({ state }: PageProps) {
  const { desk } = useDesk();
  const event = desk.event;
  const rules = useRules();
  const [open, setOpen] = useState<PageId | null>(null);
  const [resetting, setResetting] = useState(false);
  if (!event) return null;
  const program = desk.programs.find((p) => p.programId === event.programId);
  const pack = desk.packs.find((p) => p.packId === event.seasonPackId);
  const system = modeBadge(event.fieldSystemMode, fieldSystemLabel(desk, event.fieldSystemSource));
  // Without the list, the event details and the field system still open.
  const rows = rules.rows ?? [];
  return (
    <div className="evs">
      {open ? (
        <div className="evs-head">
          <button type="button" onClick={() => setOpen(null)} aria-label="Back to Event">
            <Icon name="back" size={24} />
          </button>
          <h1>{TITLES[open]}</h1>
        </div>
      ) : (
        <PageHeader title="Event" sub={`${program?.displayName ?? event.programId}, ${pack ? `${pack.seasonLabel}: ${pack.gameName}` : event.seasonPackId}. ${HOST_KIND_LABELS[event.hostKind]}${event.official ? ', official' : ''}.`} />
      )}
      {rules.problem ? <Callout kind="err">{rules.problem}</Callout> : null}
      {open === null ? (
        <>
          <Hub rows={rows} event={event} system={system} each={publishedEach(state)} open={setOpen} unsaved={Object.keys(keptFor(event)).length > 0} footer={rules.rows ? <Footer rules={rules} shown={rows} onReset={() => setResetting(true)} resetWords="RESET WHOLE EVENT" lockWords="OPEN A PART TO SEE WHEN IT LOCKS" /> : null} />
          {resetting ? <ResetDialog rows={rows} rules={rules} onClose={() => setResetting(false)} /> : null}
        </>
      ) : open === 'details' ? (
        <Card title="Event details">
          <AdminGate what="change the event details">
            <EventDetails key={event.eventKey} event={event} state={state} />
          </AdminGate>
        </Card>
      ) : open === 'system' ? (
        <FieldSystem state={state} />
      ) : (
        <AreaPage key={open} area={open} rules={rules} rows={rows} event={event} />
      )}
    </div>
  );
}

function FieldSystem({ state }: PageProps) {
  const { desk } = useDesk();
  const [switching, setSwitching] = useState(false);
  const event = desk.event!;
  const mode = event.fieldSystemMode;
  return (
    <>
      <Card title="Who scores the matches">
        <div className="card-row">
          <div>
            <p>
              <span className="badge info">{modeBadge(mode, fieldSystemLabel(desk, event.fieldSystemSource))}</span>
            </p>
            <p className="hint">
              {mode === 'linked' ? 'The field system runs and scores the matches. OpenArena never changes it.' : 'OpenArena scores the matches. The head referee confirms each result.'}
            </p>
            {mode === 'linked' ? <LinkedNotice /> : null}
          </div>
          <button type="button" className="btn" onClick={() => setSwitching(true)}>
            Switch mode
          </button>
        </div>
      </Card>
      {switching ? <SwitchModeDialog state={state} onClose={() => setSwitching(false)} /> : null}
    </>
  );
}

/** What was typed in the event details and not saved, so leaving the page does not lose it. `from`: what each of these fields was before. */
let kept: { eventKey: string; typed: Partial<StoredEvent>; from: Partial<StoredEvent> } | null = null;
const keptFor = (event: StoredEvent): Partial<StoredEvent> => (kept?.eventKey === event.eventKey ? kept.typed : {});

/** These fields of an event. A field it does not have is null, so the core can still compare it. */
const only = (event: Partial<StoredEvent>, keys: string[]): Partial<StoredEvent> => Object.fromEntries(keys.map((k) => [k, event[k as keyof StoredEvent] ?? null]));

/** The next field: the lowest number that no field has as its id or in its name. */
export function newField(fields: StoredEvent['fields']): StoredEvent['fields'][number] {
  let n = 1;
  while (fields.some((f) => f.fieldId === String(n) || f.label.trim().toLowerCase() === `field ${n}`)) n += 1;
  return { fieldId: String(n), label: `Field ${n}` };
}

/** The fields as typed. Once the schedule is published only the names still count, also when a field was typed before that. */
export const typedFields = (now: StoredEvent['fields'], typed: StoredEvent['fields'], open: boolean): StoredEvent['fields'] =>
  open ? typed : now.map((f) => ({ ...f, label: typed.find((x) => x.fieldId === f.fieldId)?.label ?? f.label }));

function EventDetails({ event, state }: PageProps & { event: StoredEvent }) {
  const { refresh, toast } = useDesk();
  // Only what was typed here is kept and sent, so a save never puts back what another desk changed.
  const [typed, setTyped] = useState<Partial<StoredEvent>>(() => keptFor(event));
  const [from, setFrom] = useState<Partial<StoredEvent>>(() => (kept?.eventKey === event.eventKey ? kept.from : {}));
  kept = { eventKey: event.eventKey, typed, from };
  const type = (patch: Partial<StoredEvent>) => {
    setAsked(false);
    setTyped((d) => ({ ...d, ...patch }));
    setFrom((f) => ({ ...only(event, Object.keys(patch)), ...f }));
  };
  const unsaved = Object.keys(typed).length > 0;
  const lock = settingLock({ lock: 'schedule' }, state);
  const sent = typed.fields ? { ...typed, fields: typedFields(event.fields, typed.fields, lock.open) } : typed;
  const draft = { ...event, ...sent };
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  /** The core asked whether published matches may stay outside the dates typed here. */
  const [asked, setAsked] = useState(false);
  const save = async () => {
    setBusy(true);
    const r = await post('/api/event/settings', { settings: sent, from: only(from, Object.keys(typed)), ...(asked ? { keepTimes: true } : {}) });
    setBusy(false);
    setAsked(!r.ok && r.body?.ask === 'keepTimes');
    // The person has read what it is now, so the next save counts from there.
    if (!r.ok && r.code === 'settingsChanged') setFrom(only(r.body!.event as StoredEvent, Object.keys(typed)));
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    setProblems([]);
    toast(says('setup.saved'));
    await refresh();
    const left = Object.entries(kept?.typed ?? {}).filter(([k, v]) => typed[k as keyof StoredEvent] !== v);
    setTyped(Object.fromEntries(left));
    setFrom((f) => only({ ...f, ...typed }, left.map(([k]) => k)));
  };
  return (
    <>
      <Problems items={problems} />
      <EventFields draft={draft} set={type} keyLocked />
      <div className="field-row">
        <label htmlFor="ev-host">Host name</label>
        <input id="ev-host" className="input" maxLength={80} value={draft.hostName} onChange={(e) => type({ hostName: e.target.value })} />
      </div>
      {draft.fields.map((f, i) => (
        <div key={f.fieldId} className="field-row">
          <label htmlFor={`ev-field-${i}`}>{draft.fields.length === 1 ? 'Field name' : `Name of field ${i + 1}`}</label>
          <div className="row">
            <input id={`ev-field-${i}`} className="input" maxLength={40} value={f.label} onChange={(e) => type({ fields: draft.fields.map((x) => (x.fieldId === f.fieldId ? { ...x, label: e.target.value } : x)) })} />
            {lock.open && draft.fields.length > 1 ? (
              /* The next field comes up where this one stood. */
              <Settle on={draft.fields.length}>
                <button type="button" className="btn" aria-label={`Remove ${f.label || `field ${i + 1}`}`} title="Remove" onClick={() => type({ fields: draft.fields.filter((x) => x.fieldId !== f.fieldId) })}>
                  <Icon name="x" />
                </button>
              </Settle>
            ) : null}
          </div>
        </div>
      ))}
      <div className="field-row">
        {lock.open ? (
          <div>
            <button type="button" className="btn" onClick={() => type({ fields: [...draft.fields, newField(draft.fields)] })}>
              <Icon name="plus" /> Add a field
            </button>
          </div>
        ) : (
          <p className="hint">The schedule is published for {event.fields.length === 1 ? 'this field' : 'these fields'}. A field can get another name. None can be added or removed.</p>
        )}
      </div>
      <div className="actions end">
        {unsaved ? <span className="hint">Not saved yet</span> : null}
        {/* What another desk changed is told first: Save then means yours. */}
        <Settle on={problems.join()}>
          <button type="button" className="btn primary" onClick={() => void save()} disabled={busy}>
            {asked ? 'Save anyway' : 'Save'}
          </button>
        </Settle>
      </div>
    </>
  );
}

/** Switch mode: a reason, the admin code again, and a plain list of what changes, refused while a match is in play. */
function SwitchModeDialog({ state, onClose }: PageProps & { onClose: () => void }) {
  const { desk, refresh, toast } = useDesk();
  const event = desk.event!;
  const program = desk.programs.find((p) => p.programId === event.programId);
  const target: FieldMode = event.fieldSystemMode === 'linked' ? 'allInOne' : 'linked';
  const [fieldSystem, setFieldSystem] = useState<string>(program?.fieldSystems[0]?.source ?? '');
  const [reason, setReason] = useState('');
  const [adminCode, setAdminCode] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const fs = target === 'linked' ? fieldSystem || null : null;
  const refusal = modeSwitchRefusal(state, event, target, fs, reason);
  const blockedNow = refusal && !/reason|Choose which field system/.test(refusal) ? refusal : null;
  const submit = async () => {
    setBusy(true);
    const r = await post('/api/event/mode', { mode: target, fieldSystem: fs, reason, adminCode });
    setBusy(false);
    setAdminCode('');
    if (!r.ok) return setProblems([r.says]);
    toast(`Switched to ${target === 'linked' ? 'linked' : 'all-in-one'} mode.`, 'ok');
    await refresh();
    onClose();
  };
  return (
    <Modal
      title={`Switch to ${target === 'linked' ? 'linked' : 'all-in-one'} mode`}
      onClose={onClose}
      busy={busy}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={busy || Boolean(refusal) || adminCode.length === 0} onClick={() => void submit()}>
            Yes, switch
          </button>
        </>
      }
    >
      {blockedNow ? <Callout kind="err">{blockedNow}</Callout> : null}
      <Problems items={problems} />
      <p>{target === 'linked' ? 'A field system runs and scores the matches. OpenArena never changes it.' : 'OpenArena runs and scores the matches from here on.'}</p>
      {target === 'linked' && program ? (
        <div className="field-row">
          <label htmlFor="sw-fs">Field system</label>
          <select id="sw-fs" className="select" value={fieldSystem} onChange={(e) => setFieldSystem(e.target.value)}>
            {program.fieldSystems.map((f) => (
              <option key={f.source} value={f.source}>
                {f.label}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div className="label" style={{ marginBottom: 6 }}>
        What changes
      </div>
      <ul>
        {modeSwitchEffects(target, fieldSystemLabel(desk, fs)).map((e) => (
          <li key={e}>{e}</li>
        ))}
      </ul>
      <div className="field-row">
        <label htmlFor="sw-reason">Reason (goes in the audit log)</label>
        <input id="sw-reason" className="input" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <div className="field-row">
        <label htmlFor="sw-code">Admin code</label>
        <input id="sw-code" className="input" type="password" autoComplete="current-password" value={adminCode} onChange={(e) => setAdminCode(e.target.value)} />
      </div>
    </Modal>
  );
}
