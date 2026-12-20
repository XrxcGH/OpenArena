import { useEffect, useState } from 'react';
import { HOST_KIND_LABELS, modeBadge, modeSwitchEffects, modeSwitchRefusal, says, type StoredEvent } from '@fieldside/domain';
import type { FieldMode } from '@fieldside/event-log';
import { post, useDesk } from '../desk.js';
import { fieldSystemLabel } from '../lib/labels.js';
import { AdminGate, PageHeader } from '../shell/AdminGate.js';
import { Modal, Problems } from '../shell/Modal.js';
import { EventFields } from '../wizard/Wizard.js';
import type { PageProps } from './index.js';

export function EventPage({ state }: PageProps) {
  const { desk } = useDesk();
  const event = desk.event;
  const [switching, setSwitching] = useState(false);
  if (!event) return null;
  const mode = event.fieldSystemMode;
  const program = desk.programs.find((p) => p.programId === event.programId);
  const pack = desk.packs.find((p) => p.packId === event.seasonPackId);
  return (
    <>
      <PageHeader title="Event" sub={`${program?.displayName ?? event.programId}, ${pack ? `${pack.seasonLabel}: ${pack.gameName}` : event.seasonPackId}. ${HOST_KIND_LABELS[event.hostKind]}${event.official ? ', official' : ''}.`} />
      <div className="cards">
        <section className="card">
          <div className="card-head">Field system mode</div>
          <div className="card-body">
            <p>
              <span className={`badge ${mode === 'allInOne' ? 'info' : 'ok'}`}>{modeBadge(mode, fieldSystemLabel(desk, event.fieldSystemSource))}</span>
            </p>
            <p className="hint">
              {mode === 'linked' ? 'Fieldside reads the field system and never changes it. Scores come from it.' : 'Fieldside runs and scores the matches. Results commit on the head referee panel.'}
            </p>
            <button type="button" className="btn" onClick={() => setSwitching(true)}>
              Switch mode
            </button>
          </div>
        </section>
      </div>
      <h2 style={{ margin: '24px 0 12px' }}>Event details</h2>
      <AdminGate what="change the event details">
        <EventDetails event={event} />
      </AdminGate>
      {switching ? <SwitchModeDialog state={state} onClose={() => setSwitching(false)} /> : null}
    </>
  );
}

function EventDetails({ event }: { event: StoredEvent }) {
  const { refresh, toast } = useDesk();
  const [draft, setDraft] = useState(event);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(event), [event.eventKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    setBusy(true);
    const r = await post('/api/event/settings', {
      settings: { name: draft.name, shortName: draft.shortName, startDate: draft.startDate, endDate: draft.endDate, timeZone: draft.timeZone, venueName: draft.venueName, hostName: draft.hostName },
    });
    setBusy(false);
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    setProblems([]);
    toast(says('setup.saved'));
    await refresh();
  };
  return (
    <section className="panel" style={{ maxWidth: 820 }}>
      <Problems items={problems} />
      <EventFields draft={draft} set={(p) => setDraft((d) => ({ ...d, ...p }))} keyLocked />
      <div className="field-row">
        <label htmlFor="ev-host">Host name</label>
        <input id="ev-host" className="input" maxLength={80} value={draft.hostName} onChange={(e) => setDraft((d) => ({ ...d, hostName: e.target.value }))} />
      </div>
      <div className="actions">
        <span className="spacer" />
        <button type="button" className="btn primary" onClick={() => void save()} disabled={busy}>
          Save
        </button>
      </div>
    </section>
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
            Switch mode
          </button>
        </>
      }
    >
      {blockedNow ? <div className="notice stop">{blockedNow}</div> : null}
      <Problems items={problems} />
      <p>{target === 'linked' ? 'A field system runs and scores the matches. Fieldside links to it and never changes it.' : 'Fieldside runs and scores the matches from here on.'}</p>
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
      <ul style={{ marginTop: 0 }}>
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
