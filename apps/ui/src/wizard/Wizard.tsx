import { useState } from 'react';
import {
  HOST_KIND_LABELS,
  MODE_CHOICES,
  PRODUCT_NAME,
  WIZARD_STEPS,
  WIZARD_STEP_LABELS,
  blankEvent,
  codeProblems,
  eventSettingsProblems,
  readinessItems,
  says,
  suggestEventKey,
  type HostKind,
  type StoredEvent,
  type WizardStep,
} from '@openarena/domain';
import { post, useDesk } from '../desk.js';
import { BackToEvents } from '../events/BackToEvents.js';
import { Problems } from '../shell/Modal.js';
import { ReadinessList, wizardReadinessInput } from '../shell/Readiness.js';
import { NetworkPicker } from '../pages/Displays.js';
import { Callout } from '../shell/pageKit.js';
import { TeamImport } from '../pages/Teams.js';

/** Shown wherever linked mode is chosen or in use: this beta has no field adapter. */
export function LinkedNotice() {
  return <Callout kind="warn">{says('mode.noAdapter')}</Callout>;
}

/** Programs with a season pack, so setup can finish. An event that already has another program keeps it in the list. */
export function offeredPrograms<P extends { programId: string }>(programs: P[], packs: Array<{ programId: string }>, current: string): P[] {
  return programs.filter((p) => p.programId === current || packs.some((k) => k.programId === p.programId));
}

/**
 * The first-run wizard: eight steps, saved as it goes. Nothing has a default
 * where the person must choose (whose event, the program, the field system
 * mode, and the codes). Every other page opens after Finish.
 */
export function Wizard() {
  const { desk, refresh, restartCore } = useDesk();
  const adminSet = desk.roles.find((r) => r.role === 'admin')?.codeSet ?? false;
  const [step, setStep] = useState<WizardStep>(adminSet ? 'host' : 'adminCode');
  const [draft, setDraft] = useState<StoredEvent>(() => desk.event ?? blankEvent());
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  // Whose event has no default: nothing is picked until the person picks it (event.json exists after the first save).
  const [hostChosen, setHostChosen] = useState(desk.event !== null);
  const index = WIZARD_STEPS.indexOf(step);
  const set = (patch: Partial<StoredEvent>) => setDraft((d) => ({ ...d, ...patch }));

  const save = async (fields: Array<keyof StoredEvent>): Promise<boolean> => {
    const settings: Record<string, unknown> = {};
    for (const f of fields) settings[f] = draft[f];
    setBusy(true);
    const r = await post('/api/event/settings', { settings });
    setBusy(false);
    if (!r.ok) {
      setProblems(r.problems ?? [r.says]);
      return false;
    }
    setProblems([]);
    await refresh();
    return true;
  };

  const next = () => setStep(WIZARD_STEPS[Math.min(index + 1, WIZARD_STEPS.length - 1)]!);
  const back = () => {
    setProblems([]);
    setStep(WIZARD_STEPS[Math.max(index - 1, adminSet ? 1 : 0)]!);
  };

  const finish = async () => {
    setBusy(true);
    const r = await post<{ says: string }>('/api/wizard/finish', {});
    setBusy(false);
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    // restartCore() posts the one toast for this step.
    await restartCore();
  };

  const program = desk.programs.find((p) => p.programId === draft.programId) ?? null;
  const packs = desk.packs.filter((p) => p.programId === draft.programId);

  let content;
  switch (step) {
    case 'adminCode':
      content = <AdminCodeStep onDone={async () => {
        await refresh();
        setStep('host');
      }} />;
      break;
    case 'host':
      content = (
        <>
          <p>Whose event is this? It decides what OpenArena offers later, such as robot control, which is only ever for Groundwork in-house events.</p>
          <div className="choice-list" role="radiogroup" aria-label="Whose event">
            {(Object.keys(HOST_KIND_LABELS) as HostKind[]).map((k) => (
              <label key={k} className={`choice${hostChosen && draft.hostKind === k ? ' selected' : ''}`}>
                <input type="radio" name="host" checked={hostChosen && draft.hostKind === k} onChange={() => {
                  setHostChosen(true);
                  set({ hostKind: k });
                }} />
                <span>{HOST_KIND_LABELS[k]}</span>
              </label>
            ))}
          </div>
          <div className="field-row" style={{ marginTop: 16 }}>
            <label htmlFor="host-name">Host name (an organization or team, shown on the About card)</label>
            <input id="host-name" className="input" maxLength={80} value={draft.hostName} onChange={(e) => set({ hostName: e.target.value })} />
          </div>
          <label className="checkbox">
            <input type="checkbox" checked={draft.official} onChange={(e) => set({ official: e.target.checked, ...(e.target.checked && draft.fieldSystemMode === 'allInOne' ? { fieldSystemMode: null } : {}) })} />
            <span>This is an official event (FIRST official status). Official events run linked only.</span>
          </label>
          <Nav busy={busy} onBack={null} onNext={async () => {
            if (!hostChosen) return setProblems(['Choose whose event this is.']);
            if (await save(['hostKind', 'hostName', 'official'])) next();
          }} />
        </>
      );
      break;
    case 'program':
      content = (
        <>
          <div className="field-row">
            <label htmlFor="program">Program</label>
            <select id="program" className="select" value={draft.programId} onChange={(e) => set({ programId: e.target.value, seasonPackId: '', fieldSystemSource: null })}>
              <option value="">Choose a program</option>
              {offeredPrograms(desk.programs, desk.packs, draft.programId).map((p) => (
                <option key={p.programId} value={p.programId}>
                  {p.displayName}
                </option>
              ))}
            </select>
          </div>
          {draft.programId ? (
            <div className="field-row">
              <label htmlFor="pack">Season pack</label>
              <select id="pack" className="select" value={draft.seasonPackId} onChange={(e) => set({ seasonPackId: e.target.value })}>
                <option value="">Choose a season pack</option>
                {packs.map((p) => (
                  <option key={p.packId} value={p.packId}>
                    {p.seasonLabel}: {p.gameName}
                    {p.fictional && !/fictional/i.test(p.gameName) ? ' (fictional, for practice)' : ''}
                  </option>
                ))}
              </select>
              {packs.length === 0 ? <span className="hint">No season pack is installed for this program yet.</span> : null}
            </div>
          ) : null}
          <fieldset className="field-row" style={{ border: 0, padding: 0, margin: '8px 0 16px' }}>
            <legend style={{ marginBottom: 8, fontWeight: 600 }}>
              Is a field system, such as {program?.fieldSystems[0]?.label ?? 'the official scoring system'}, running the matches?
            </legend>
            <div className="choice-list">
              {MODE_CHOICES.map((c) => {
                const off = c.mode === 'allInOne' && draft.official;
                return (
                  <label key={c.mode} className={`choice${draft.fieldSystemMode === c.mode ? ' selected' : ''}${off ? ' disabled' : ''}`}>
                    <input type="radio" name="mode" disabled={off} checked={draft.fieldSystemMode === c.mode} onChange={() => set({ fieldSystemMode: c.mode, ...(c.mode === 'allInOne' ? { fieldSystemSource: null } : {}) })} />
                    <span>
                      <strong>{c.mode === 'linked' ? 'Linked' : 'All-in-one'}</strong>
                      <span className="why">{off ? says('mode.officialLinkedOnly') : c.answer}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
          {draft.fieldSystemMode === 'linked' ? <LinkedNotice /> : null}
          {draft.fieldSystemMode === 'linked' && program ? (
            <div className="field-row">
              <label htmlFor="field-system">Which field system?</label>
              <select id="field-system" className="select" value={draft.fieldSystemSource ?? ''} onChange={(e) => set({ fieldSystemSource: e.target.value || null })}>
                <option value="">Choose the field system</option>
                {program.fieldSystems.map((f) => (
                  <option key={f.source} value={f.source}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <p className="hint">The mode can change later between matches with Switch mode on the Event page, with the admin code and a reason.</p>
          <Nav busy={busy} onBack={back} onNext={async () => (await save(['programId', 'seasonPackId', 'fieldSystemMode', 'fieldSystemSource'])) && next()} />
        </>
      );
      break;
    case 'event':
      content = (
        <>
          <EventFields draft={draft} set={set} keyLocked={false} />
          <Nav
            busy={busy}
            onBack={back}
            onNext={async () => {
              const p = eventSettingsProblems(draft);
              if (p.length > 0) return setProblems(p);
              if (await save(['name', 'eventKey', 'shortName', 'startDate', 'endDate', 'timeZone', 'venueName', 'fields'])) next();
            }}
          />
        </>
      );
      break;
    case 'network':
      content = (
        <>
          <p>Pick the network tablets and screens join. OpenArena never listens on every network at once; until you pick one, it serves this computer only.</p>
          <NetworkPicker
            onSaved={next}
            submitLabel="Save and continue"
            note={<p className="hint">OpenArena starts serving the networks you pick when you finish setup.</p>}
            extra={
              <>
                <button type="button" className="btn" onClick={back}>
                  Back
                </button>
                <span className="spacer" />
                <button type="button" className="btn" onClick={next}>
                  Serve this computer only for now
                </button>
              </>
            }
          />
        </>
      );
      break;
    case 'teams':
      content = (
        <>
          <TeamImport />
          <p className="hint">Teams can be added or changed later on the Teams page. Team numbers and team names only: no people.</p>
          <Problems items={problems} />
          <div className="actions" style={{ marginTop: 16 }}>
            <button type="button" className="btn" onClick={back} disabled={busy}>
              Back
            </button>
            <span className="spacer" />
            <button type="button" className="btn primary" onClick={next} disabled={busy}>
              Save and continue
            </button>
          </div>
        </>
      );
      break;
    case 'codes':
      content = <CrewCodesStep onDone={next} onBack={back} />;
      break;
    case 'ready':
      content = <ReadyStep onBack={back} onFinish={() => void finish()} busy={busy} />;
      break;
  }

  return (
    <>
      <div className="page-header">
        <h1>{adminSet && desk.library?.enabled && !desk.library.firstEvent ? 'Set up a new event' : `Set up ${PRODUCT_NAME}`}</h1>
        <div className="page-sub">{says('setup.wizardNeeded')}</div>
        {desk.library?.enabled ? <BackToEvents /> : null}
      </div>
      <div className="wizard">
        <ol className="wizard-steps" aria-label="Setup steps">
          {WIZARD_STEPS.map((s, i) => (
            <li key={s} className={s === step ? 'current' : i < index ? 'done' : ''} aria-current={s === step ? 'step' : undefined}>
              <span className="num">{i + 1}</span>
              {WIZARD_STEP_LABELS[s]}
            </li>
          ))}
        </ol>
        <section className="panel">
          <div className="panel-head">
            Step {index + 1} of {WIZARD_STEPS.length}: {WIZARD_STEP_LABELS[step]}
          </div>
          {step !== 'teams' ? <Problems items={problems} /> : null}
          {content}
        </section>
      </div>
    </>
  );
}

function Nav({ busy, onBack, onNext }: { busy: boolean; onBack: (() => void) | null; onNext: () => void | Promise<unknown> }) {
  return (
    <div className="actions" style={{ marginTop: 16 }}>
      {onBack ? (
        <button type="button" className="btn" onClick={onBack} disabled={busy}>
          Back
        </button>
      ) : null}
      <span className="spacer" />
      <button type="button" className="btn primary" onClick={() => void onNext()} disabled={busy}>
        Save and continue
      </button>
    </div>
  );
}

type CrewRole = 'scorer' | 'official';

/** Wizard step 7: the scorer and Official codes, each typed twice, with the admin code once. Skippable. */
export function CrewCodesStep({ onDone, onBack }: { onDone: () => void; onBack: () => void }) {
  const { desk, refresh } = useDesk();
  const [codes, setCodes] = useState<Record<CrewRole, { code: string; confirm: string }>>({ scorer: { code: '', confirm: '' }, official: { code: '', confirm: '' } });
  const [adminCode, setAdminCode] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const isSet = (role: CrewRole) => desk.roles.some((r) => r.role === role && r.codeSet);
  const typed = (['scorer', 'official'] as const).filter((r) => codes[r].code !== '' || codes[r].confirm !== '');
  const bothSet = isSet('scorer') && isSet('official');
  const setCode = (role: CrewRole, patch: Partial<{ code: string; confirm: string }>) => setCodes((c) => ({ ...c, [role]: { ...c[role], ...patch } }));

  const submit = async () => {
    if (typed.length === 0) {
      if (bothSet) return onDone();
      return setProblems(['Type a scorer code or an Official code, or press Skip for now.']);
    }
    const p: string[] = [];
    for (const role of typed) {
      p.push(...codeProblems(role, codes[role].code));
      if (codes[role].code !== codes[role].confirm) p.push('The two codes do not match. Type the same code twice.');
    }
    if (!adminCode) p.push('Type the admin code.');
    if (p.length > 0) return setProblems(p);
    setBusy(true);
    for (const role of typed) {
      const r = await post('/api/codes/set', { role, code: codes[role].code, confirm: codes[role].confirm, adminCode });
      if (!r.ok) {
        setBusy(false);
        setProblems(r.problems ?? [r.says]);
        await refresh();
        return;
      }
      setCode(role, { code: '', confirm: '' });
    }
    setBusy(false);
    setAdminCode('');
    setProblems([]);
    await refresh();
    onDone();
  };

  const row = (role: CrewRole, label: string) => (
    <div className="field-grid" key={role}>
      <div className="field-row">
        <label htmlFor={`${role}-code`}>
          {label} <span className={`badge ${isSet(role) ? 'ok' : 'off'}`}>{isSet(role) ? '✓ Set' : 'Not set'}</span>
        </label>
        <input id={`${role}-code`} className="input" type="password" autoComplete="new-password" value={codes[role].code} onChange={(e) => setCode(role, { code: e.target.value })} />
      </div>
      <div className="field-row">
        <label htmlFor={`${role}-confirm`}>Type it again</label>
        <input id={`${role}-confirm`} className="input" type="password" autoComplete="new-password" value={codes[role].confirm} onChange={(e) => setCode(role, { confirm: e.target.value })} />
      </div>
    </div>
  );

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p>Scorer tablets sign in with the scorer code. The head referee signs in with the Official code, which also unloads a stopped match, sets a replay, and corrects a score. Codes belong to this computer and every event on it.</p>
      <Problems items={problems} />
      {row('scorer', 'Scorer code')}
      {row('official', 'Official code (head referee)')}
      <div className="field-grid">
        <div className="field-row">
          <label htmlFor="crew-admin">Admin code</label>
          <input id="crew-admin" className="input" type="password" autoComplete="current-password" value={adminCode} onChange={(e) => setAdminCode(e.target.value)} />
        </div>
      </div>
      <p className="hint">You can set them later on Roles and access.</p>
      <div className="actions" style={{ marginTop: 16 }}>
        <button type="button" className="btn" onClick={onBack} disabled={busy}>
          Back
        </button>
        <span className="spacer" />
        <button type="button" className="btn" onClick={onDone} disabled={busy}>
          Skip for now
        </button>
        <button type="submit" className="btn primary" disabled={busy}>
          {bothSet && typed.length === 0 ? 'Continue' : 'Set the codes and continue'}
        </button>
      </div>
    </form>
  );
}

/** Wizard step 8: the ready check before Finish. Its rows have no Go to buttons: the pages open after Finish. */
export function ReadyStep({ onBack, onFinish, busy }: { onBack: () => void; onFinish: () => void; busy: boolean }) {
  const { desk } = useDesk();
  return (
    <>
      <p>What to check before the first match. Overview keeps this list up to date once the event is running.</p>
      <ReadinessList items={readinessItems(wizardReadinessInput(desk))} />
      <div className="actions" style={{ marginTop: 16 }}>
        <button type="button" className="btn" onClick={onBack} disabled={busy}>
          Back
        </button>
        <span className="spacer" />
        <button type="button" className="btn primary" onClick={onFinish} disabled={busy}>
          Finish setup
        </button>
      </div>
    </>
  );
}

function AdminCodeStep({ onDone }: { onDone: () => Promise<void> }) {
  const [code, setCode] = useState('');
  const [confirm, setConfirm] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const p = codeProblems('admin', code);
    if (code !== confirm) p.push('The two codes do not match. Type the same code twice.');
    if (p.length > 0) return setProblems(p);
    setBusy(true);
    const r = await post('/api/wizard/admin-code', { code, confirm });
    setBusy(false);
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    setCode('');
    setConfirm('');
    await onDone();
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p>OpenArena ships with no codes. Choose the admin code now. It unlocks setup, role codes, and the mode switch. Keep it off paper that leaves the desk.</p>
      <Problems items={problems} />
      <div className="field-grid">
        <div className="field-row">
          <label htmlFor="admin-code">Admin code</label>
          <input id="admin-code" className="input" type="password" autoComplete="new-password" value={code} onChange={(e) => setCode(e.target.value)} />
        </div>
        <div className="field-row">
          <label htmlFor="admin-confirm">Type it again</label>
          <input id="admin-confirm" className="input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </div>
      </div>
      <p className="hint">At least 8 characters, not a straight run like 12345678. Codes are stored only as hashes.</p>
      <div className="actions">
        <span className="spacer" />
        <button type="submit" className="btn primary" disabled={busy}>
          Set the admin code
        </button>
      </div>
    </form>
  );
}

const ZONES = (() => {
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  } catch {
    return [];
  }
})();

/** The event's name, key, dates, time zone, and venue. Shared with the Event page. */
export function EventFields({ draft, set, keyLocked }: { draft: StoredEvent; set: (p: Partial<StoredEvent>) => void; keyLocked: boolean }) {
  const [keyTouched, setKeyTouched] = useState(Boolean(draft.eventKey));
  // Shown on the button only: the field stays empty until the person picks a zone, so it never looks set when it is not.
  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <div className="field-grid">
      <div className="field-row" style={{ gridColumn: '1 / -1' }}>
        <label htmlFor="ev-name">Event name</label>
        <input
          id="ev-name"
          className="input"
          maxLength={80}
          value={draft.name}
          onChange={(e) => set({ name: e.target.value, ...(!keyLocked && !keyTouched ? { eventKey: suggestEventKey(e.target.value) } : {}) })}
        />
      </div>
      <div className="field-row">
        <label htmlFor="ev-key">Event key</label>
        <input id="ev-key" className="input mono" maxLength={40} value={draft.eventKey} disabled={keyLocked} onChange={(e) => {
          setKeyTouched(true);
          set({ eventKey: e.target.value.toLowerCase() });
        }} />
        <span className="hint">{keyLocked ? 'Fixed: the event log is named for it.' : 'Lowercase letters, digits, and dashes. It names the event log and cannot change later.'}</span>
      </div>
      <div className="field-row">
        <label htmlFor="ev-short">Short name (score bars, at most 12)</label>
        <input id="ev-short" className="input" maxLength={12} value={draft.shortName} onChange={(e) => set({ shortName: e.target.value })} />
      </div>
      <div className="field-row">
        <label htmlFor="ev-start">First day</label>
        <input id="ev-start" className="input" type="date" value={draft.startDate} onChange={(e) => set({ startDate: e.target.value, ...(!draft.endDate ? { endDate: e.target.value } : {}) })} />
      </div>
      <div className="field-row">
        <label htmlFor="ev-end">Last day</label>
        <input id="ev-end" className="input" type="date" value={draft.endDate} onChange={(e) => set({ endDate: e.target.value })} />
      </div>
      <div className="field-row wide">
        <label htmlFor="ev-tz">Time zone</label>
        <input id="ev-tz" className="input" list="ev-tz-list" value={draft.timeZone} onChange={(e) => set({ timeZone: e.target.value })} />
        <datalist id="ev-tz-list">
          {ZONES.map((z) => (
            <option key={z} value={z} />
          ))}
        </datalist>
        {!draft.timeZone ? (
          <button type="button" className="btn small" style={{ alignSelf: 'flex-start' }} onClick={() => set({ timeZone: localZone })}>
            Use this computer's time zone ({localZone})
          </button>
        ) : null}
      </div>
      <div className="field-row wide">
        <label htmlFor="ev-venue">Venue (optional, kept off the air by default)</label>
        <input id="ev-venue" className="input" maxLength={80} value={draft.venueName ?? ''} onChange={(e) => set({ venueName: e.target.value || null })} />
      </div>
    </div>
  );
}
