import { useState } from 'react';
import {
  DEFAULT_ADMIN_CODE,
  HOST_KIND_LABELS,
  MIN_CODE_LENGTH,
  MODE_CHOICES,
  PRODUCT_NAME,
  SHELTER_PLACE_MAX,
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
import { clearKept, setupKey, useKept } from '../lib/kept.js';
import { AdminGate } from '../shell/AdminGate.js';
import { Problems } from '../shell/Modal.js';
import { ReadinessList, wizardReadinessInput } from '../shell/Readiness.js';
import { NetworkPicker } from '../pages/Displays.js';
import { ChangeCodeDialog } from '../pages/Roles.js';
import { Callout } from '../shell/pageKit.js';
import { TeamImport } from '../pages/Teams.js';
import { Icon } from '../shell/icons.js';
import { Settle } from '../shell/Settle.js';

/** Shown wherever linked mode is chosen or in use: this beta has no field adapter. */
export function LinkedNotice() {
  return <Callout kind="warn">{says('mode.noAdapter')}</Callout>;
}

/** Programs with a season pack, so setup can finish. An event that already has another program keeps it in the list. */
export function offeredPrograms<P extends { programId: string }>(programs: P[], packs: Array<{ programId: string }>, current: string): P[] {
  return programs.filter((p) => p.programId === current || packs.some((k) => k.programId === p.programId));
}

/**
 * The first-run wizard: seven steps, saved as it goes. Nothing has a default
 * where the person must choose (whose event, the program, and the field
 * system mode); the admin code starts at 2027 and is set only by finishing its
 * step. Every other page opens after Finish. The step and what is typed in it
 * are kept in this window, so a core restart comes back to the same place.
 */
export function Wizard() {
  const { desk, refresh, restartCore } = useDesk();
  const adminSet = desk.adminCode.set;
  const [keptStep, setStep] = useKept<WizardStep>(setupKey(desk, 'step'), () => (adminSet && desk.event && desk.session?.role === 'admin' ? 'host' : 'adminCode'));
  const step = adminSet ? keptStep : 'adminCode';
  const [draft, setDraft] = useKept<StoredEvent>(setupKey(desk, 'draft'), () => desk.event ?? blankEvent());
  /** The event as this page last saw it saved, so another desk's setup is not overwritten unseen. */
  const [base, setBase] = useKept<StoredEvent>(setupKey(desk, 'base'), () => desk.event ?? blankEvent());
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  // Whose event has no default: nothing is picked until the person picks it (event.json exists after the first save).
  const [hostChosen, setHostChosen] = useKept(setupKey(desk, 'hostChosen'), () => desk.event !== null);
  const index = WIZARD_STEPS.indexOf(step);
  const set = (patch: Partial<StoredEvent>) => setDraft((d) => ({ ...d, ...patch }));

  const save = async (fields: Array<keyof StoredEvent>): Promise<boolean> => {
    const settings: Record<string, unknown> = {};
    const from: Record<string, unknown> = {};
    for (const f of fields) {
      settings[f] = draft[f];
      from[f] = base[f] ?? null;
    }
    // Only the fields of this step: what another desk changed in a later one is still told there.
    const seen = (now: StoredEvent) => setBase((b) => ({ ...b, ...Object.fromEntries(fields.map((f) => [f, now[f]])) }));
    setBusy(true);
    const r = await post<{ event: StoredEvent }>('/api/event/settings', { settings, from });
    setBusy(false);
    if (!r.ok) {
      if (r.code === 'settingsChanged') seen(r.body!.event as StoredEvent);
      setProblems(r.problems ?? [r.says]);
      return false;
    }
    seen(r.event);
    setProblems([]);
    await refresh();
    return true;
  };

  const next = () => setStep(WIZARD_STEPS[Math.min(index + 1, WIZARD_STEPS.length - 1)]!);
  const back = () => {
    setProblems([]);
    setStep(WIZARD_STEPS[Math.max(index - 1, 0)]!);
  };

  const finish = async () => {
    setBusy(true);
    const r = await post<{ says: string }>('/api/wizard/finish', {});
    setBusy(false);
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    clearKept();
    // restartCore() posts the one toast for this step.
    await restartCore();
  };

  const program = desk.programs.find((p) => p.programId === draft.programId) ?? null;
  const packs = desk.packs.filter((p) => p.programId === draft.programId);

  // What another desk changed is told first: Save and continue then means yours.
  const asks = `${step} ${problems.join()}`;
  let content;
  switch (step) {
    case 'adminCode':
      content = <AdminCodeStep onDone={next} />;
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
            <label htmlFor="host-name">Host name (an organization or team)</label>
            <input id="host-name" className="input" maxLength={80} value={draft.hostName} onChange={(e) => set({ hostName: e.target.value })} />
          </div>
          <label className="checkbox">
            <input type="checkbox" checked={draft.official} onChange={(e) => set({ official: e.target.checked, ...(e.target.checked && draft.fieldSystemMode === 'allInOne' ? { fieldSystemMode: null } : {}) })} />
            <span>This is an official event (FIRST official status). Its own field system scores the matches, and OpenArena only shows them.</span>
          </label>
          <Nav busy={busy} asks={asks} onBack={back} onNext={async () => {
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
          <fieldset className="field-row question">
            <legend>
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
          <Nav busy={busy} asks={asks} onBack={back} onNext={async () => {
            if (packs.length > 0 && !draft.seasonPackId) return setProblems(['Choose the season pack.']);
            if (await save(['programId', 'seasonPackId', 'fieldSystemMode', 'fieldSystemSource'])) next();
          }} />
        </>
      );
      break;
    case 'event':
      content = (
        <>
          <EventFields draft={draft} set={set} keyLocked={false} />
          <Nav
            busy={busy}
            asks={asks}
            onBack={back}
            onNext={async () => {
              const p = eventSettingsProblems(draft);
              if (p.length > 0) return setProblems(p);
              if (await save(['name', 'eventKey', 'shortName', 'startDate', 'endDate', 'timeZone', 'venueName', 'shelterPlace', 'fields'])) next();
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
        <TeamImport
          next={next}
          nav={
            <button type="button" className="btn" onClick={back} disabled={busy}>
              Back
            </button>
          }
        >
          <p className="hint">Teams can be added or changed later on the Teams page. Team numbers and team names only: no people.</p>
          <Problems items={problems} />
        </TeamImport>
      );
      break;
    case 'ready':
      content = <ReadyStep onBack={back} onFinish={() => void finish()} busy={busy} />;
      break;
  }

  return (
    <>
      <div className="page-header wizard-head">
        <h1>{adminSet && desk.library?.enabled && !desk.library.firstEvent ? 'Set up a new event' : `Set up ${PRODUCT_NAME}`}</h1>
        <div className="page-sub">{says('setup.wizardNeeded')}</div>
        {desk.library?.enabled ? <BackToEvents /> : null}
      </div>
      <div className="wizard">
        <ol className="wizard-steps" aria-label="Setup steps">
          {WIZARD_STEPS.map((s, i) => (
            <li key={s} className={s === step ? 'current' : i < index ? 'done' : ''} aria-current={s === step ? 'step' : undefined}>
              <span className="num">{i < index ? <Icon name="check" size={14} /> : i + 1}</span>
              {WIZARD_STEP_LABELS[s]}
            </li>
          ))}
        </ol>
        <section className="panel">
          <div className="panel-head">
            Step {index + 1} of {WIZARD_STEPS.length}: {WIZARD_STEP_LABELS[step]}
          </div>
          {step !== 'teams' ? <Problems items={problems} /> : null}
          {/* The way on of the next step comes up where the one of this step stood. */}
          <Settle on={step}>{content}</Settle>
        </section>
      </div>
    </>
  );
}

function Nav({ busy, asks, onBack, onNext }: { busy: boolean; asks: string; onBack: () => void; onNext: () => void | Promise<unknown> }) {
  return (
    <div className="actions" style={{ marginTop: 16 }}>
      <Settle on={asks}>
        <button type="button" className="btn" onClick={onBack} disabled={busy}>
          Back
        </button>
        <span className="spacer" />
        <button type="button" className="btn primary" onClick={() => void onNext()} disabled={busy}>
          Save and continue
        </button>
      </Settle>
    </div>
  );
}

/** Wizard step 7: the ready check before Finish. Its rows have no Go to buttons: the pages open after Finish. */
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

/**
 * Wizard step 1. The field starts at the default code, in plain sight, and
 * nothing is set until the person presses the button. A computer that already
 * has a code keeps it, or changes it with the current one.
 */
export function AdminCodeStep({ onDone }: { onDone: () => unknown }) {
  const { desk, refresh } = useDesk();
  const [code, setCode] = useState<string>(DEFAULT_ADMIN_CODE);
  const [changing, setChanging] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  if (desk.adminCode.set) {
    return (
      <AdminGate what="set up this event">
        <p>The admin code is already set on this computer. Every device signs in with it. Keep it, or change it with the current one.</p>
        {desk.adminCode.isDefault ? <p className="hint">{says('access.defaultCodeHere')}</p> : null}
        <div className="actions" style={{ marginTop: 16 }}>
          <button type="button" className="btn" onClick={() => setChanging(true)}>
            Change the code
          </button>
          <span className="spacer" />
          <button type="button" className="btn primary" onClick={() => onDone()}>
            Keep it and continue
          </button>
        </div>
        {changing ? <ChangeCodeDialog onClose={() => setChanging(false)} /> : null}
      </AdminGate>
    );
  }
  const submit = async () => {
    const p = codeProblems(code);
    if (p.length > 0) return setProblems(p);
    setBusy(true);
    const r = await post('/api/wizard/admin-code', { code, confirm: code });
    if (!r.ok) {
      setBusy(false);
      return setProblems(r.problems ?? [r.says]);
    }
    await refresh();
    onDone();
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p>Every device signs in with this one code: the desk, the scorer tablets, and the head referee. Keep {DEFAULT_ADMIN_CODE}, or type your own.</p>
      <Problems items={problems} />
      <div className="field-row">
        <label htmlFor="admin-code">Admin code</label>
        <input id="admin-code" className="input" type="text" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
      </div>
      <p className="hint">At least {MIN_CODE_LENGTH} characters, not one character repeated or a straight run like 1234. You can change it later on Roles and access.</p>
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
      <div className="field-row wide">
        <label htmlFor="ev-key">Event key</label>
        <input id="ev-key" className="input mono" maxLength={40} value={draft.eventKey} disabled={keyLocked} onChange={(e) => {
          setKeyTouched(true);
          set({ eventKey: e.target.value.toLowerCase() });
        }} />
        <span className="hint">{keyLocked ? 'Fixed: the event log is named for it.' : 'Lowercase letters, digits, and dashes. It names the event log and cannot change later.'}</span>
      </div>
      <div className="field-row">
        <label htmlFor="ev-short">Short name (12 characters or fewer)</label>
        <input id="ev-short" className="input" maxLength={12} value={draft.shortName} onChange={(e) => set({ shortName: e.target.value })} />
      </div>
      <div className="field-pair">
      <div className="field-row">
        <label htmlFor="ev-start">First day</label>
        <input id="ev-start" className="input" type="date" value={draft.startDate} onChange={(e) => set({ startDate: e.target.value, ...(!draft.endDate ? { endDate: e.target.value } : {}) })} />
      </div>
      <div className="field-row">
        <label htmlFor="ev-end">Last day</label>
        <input id="ev-end" className="input" type="date" value={draft.endDate} onChange={(e) => set({ endDate: e.target.value })} />
      </div>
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
        <label htmlFor="ev-venue">Venue (optional, not shown on screens)</label>
        <input id="ev-venue" className="input" maxLength={80} value={draft.venueName ?? ''} onChange={(e) => set({ venueName: e.target.value || null })} />
      </div>
      <div className="field-row wide">
        <label htmlFor="ev-shelter">Shelter place in a storm (optional)</label>
        <input id="ev-shelter" className="input" maxLength={SHELTER_PLACE_MAX} placeholder="East hallway" value={draft.shelterPlace ?? ''} onChange={(e) => set({ shelterPlace: e.target.value || null })} />
        <span className="hint">The emergency banner sends everybody there when the desk picks Shelter, then Storm.</span>
      </div>
    </div>
  );
}
