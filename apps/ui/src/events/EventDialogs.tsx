import { useCallback, useEffect, useState } from 'react';
import { matchName, message, says, type DeskInfo, type EventDeleteDetails, type EventSummary, type OpenArenaState } from '@openarena/domain';
import { useDesk } from '../desk.js';
import { compareSays } from '../lib/backupCompare.js';
import { dateRange } from '../lib/labels.js';
import { DialogStopAll } from '../shell/FieldKeys.js';
import { Modal, Problems } from '../shell/Modal.js';
import { Callout } from '../shell/pageKit.js';
import { Labeled } from '../pages/allinone/parts.js';
import { cannotOpen, DeleteButton, EventTable, folderNote, useEventsList } from './EventsHome.js';
import { deleteEvent, fetchDeleteDetails, restartForSwitch, switchEvent, type DeleteDone, type SwitchDone } from './eventsApi.js';

/** What the person asked for: open (a picked event, an id from Recent events, or the picker), a new event, close, or delete. */
export type EventRequest = { kind: 'open'; target?: EventSummary; id?: string } | { kind: 'new' } | { kind: 'close' } | { kind: 'delete'; target: EventSummary; onDeleted: (says: string) => void; onGone: () => void };

const EMERGENCY_BLOCKS = 'The emergency banner is up. Clear it first, so no screen drops it without someone deciding to.';
const BUSY_SAYS = 'Stopping the robot and saving this event.';

/** The name a sentence uses for an event. */
const nameOf = (e: { shortName?: string; name?: string } | null | undefined, fallback: string): string => e?.shortName || e?.name || fallback;

/** The lines and callouts the confirm dialog shows for this event's state now. */
export function confirmNotes(kind: 'open' | 'new' | 'close', state: OpenArenaState, home: boolean): { lines: string[]; warn: string[]; info: string[]; blocked: string | null } {
  const lines = [kind === 'close' ? 'Screens show "No event is open" until you open an event.' : 'Screens show their last picture for a few seconds, then show the new event.', 'Tablets and other devices sign in again. This computer stays signed in.'];
  const warn: string[] = [];
  const info: string[] = [];
  if (!home) {
    if ((state.robot.setting?.value ?? 'off') !== 'off') warn.push('Robot control is on. OpenArena presses Stop All, waits up to 2 seconds for the robot to confirm STOP, and turns robot control off before it closes this event.');
    for (const r of Object.values(state.matches.byKey)) {
      if (r?.state === 'running') warn.push(`${matchName(r.match)} is running. Stop All aborts it. When this event is open again, a head referee decides whether to replay it.`);
      else if (r?.state === 'loaded') info.push(`${matchName(r.match)} is loaded. It waits, as it is, until this event is open again.`);
    }
  }
  return { lines, warn, info, blocked: state.alerts.emergency ? EMERGENCY_BLOCKS : null };
}

/** One confirm dialog for open, close, and new. */
export function ConfirmSwitch({
  kind,
  target,
  state,
  desk,
  onCancel,
  onDone,
}: {
  kind: 'open' | 'new' | 'close';
  target: EventSummary | null;
  state: OpenArenaState;
  desk: DeskInfo;
  onCancel: () => void;
  onDone: (r: SwitchDone) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const home = desk.library?.home ?? false;
  const cur = nameOf(desk.event, 'this event');
  const targetName = target ? `${target.name || target.shortName || 'an event still in setup'}${target.movedAside ? ' (kept from before the restore)' : ''}` : 'the event';
  const notes = confirmNotes(kind, state, home);
  const title = kind === 'open' ? (home ? 'Open an event' : 'Open another event') : kind === 'close' ? 'Close this event' : 'New event';
  const lead =
    kind === 'open'
      ? home
        ? `OpenArena opens ${targetName}.`
        : `OpenArena closes ${cur} and opens ${targetName}. Everything in ${cur} is saved, and you can open it again from the Events list.`
      : kind === 'close'
        ? `OpenArena closes ${cur} and shows the Events list. Everything is saved, and you can open it again from there.`
        : home
          ? 'OpenArena makes a new event folder and opens its setup.'
          : `OpenArena closes ${cur} and opens the setup for a new event. Everything in ${cur} is saved, and you can open it again from the Events list.`;
  const primary = kind === 'open' ? 'Open event' : kind === 'close' ? 'Close event' : 'Start setup';

  const go = async () => {
    setBusy(true);
    setProblem(null);
    const r = await switchEvent(kind, target?.id);
    if (!r.ok) {
      setBusy(false);
      return setProblem(r.says);
    }
    onDone(r);
  };

  return (
    <Modal
      title={title}
      onClose={onCancel}
      busy={busy}
      actions={
        <>
          <DialogStopAll state={state} />
          <span className="spacer" />
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn primary" onClick={() => void go()} disabled={busy || notes.blocked !== null}>
            {primary}
          </button>
        </>
      }
    >
      {problem ? <Problems items={[problem]} /> : null}
      {notes.blocked ? (
        <Callout kind="err" role="alert">
          {notes.blocked}
        </Callout>
      ) : null}
      <p>{lead}</p>
      <ul>
        {notes.lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      {notes.warn.map((w) => (
        <Callout key={w} kind="warn">
          {w}
        </Callout>
      ))}
      {notes.info.map((i) => (
        <Callout key={i}>{i}</Callout>
      ))}
      {target?.movedAside ? <Callout>{says('events.openAside')}</Callout> : null}
      {busy ? (
        <p role="status" className="muted">
          {BUSY_SAYS}
        </p>
      ) : null}
    </Modal>
  );
}

/** The event as the delete dialog names it: its name, or its folder when it has none, its dates, and its folder when another event looks the same. */
export function eventToDelete(e: EventSummary): string {
  const name = nameOf({ name: e.name, shortName: e.name ? '' : e.shortName }, `the event in the folder ${e.id}`);
  const more = [dateRange(e.startDate, e.endDate), folderNote(e)].filter(Boolean).join(', ');
  return more ? `${name} (${more})` : name;
}

const when = (iso: string): string => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** What the delete dialog says about this event, a line each: what goes, what it holds, and any copies. */
export function deleteNotes(e: EventSummary, d: EventDeleteDetails | null): string[] {
  const copies = e.restoreCopies ?? 0;
  const n = d?.matchesScored ?? null;
  const matches = n === null ? says('events.deleteMatchesUnknown') : n === 0 ? says('events.deleteNoMatches') : n === 1 ? says('events.deleteMatch') : says('events.deleteMatches').replace('{count}', String(n));
  return [
    says('events.deleteConfirm').replace('{event}', () => eventToDelete(e)),
    ...(d ? [[matches, ...(d.lastChangedAt ? [says('events.deleteLastChange').replace('{when}', when(d.lastChangedAt))] : [])].join(' ')] : []),
    ...(e.movedAside ? [says('events.deleteAside')] : []),
    ...(copies === 1 ? [says('events.deleteCopy')] : copies > 1 ? [says('events.deleteCopies').replace('{count}', String(copies))] : []),
  ];
}

/** The line about the backup that holds the most of the event, and whether there is one that is surely its own. */
export function backupNote(d: EventDeleteDetails): { found: boolean; text: string } {
  if (d.backup) {
    const { path, writtenAt, unproven } = d.backup;
    return { found: !unproven, text: says(unproven ? 'events.deleteBackupUnproven' : 'events.deleteBackup').replace('{when}', writtenAt ? when(writtenAt) : 'time not known').replace('{folder}', () => path) };
  }
  if (d.backupUnknown) return { found: false, text: says('events.deleteBackupUnknown') };
  const folder = d.backupFolder;
  return { found: false, text: folder ? says('events.deleteNoBackupIn').replace('{folder}', () => folder) : says('events.deleteNoBackup') };
}

/** How a backup compares with the event: a warning when it is behind, plain lines when it is not. */
export function CompareLines({ says: { alarm, lines } }: { says: ReturnType<typeof compareSays> }) {
  const body = lines.map((l) => <p key={l}>{l}</p>);
  return alarm ? <Callout kind="warn">{body}</Callout> : <>{body}</>;
}

/** The body of the delete dialog: what is lost, and what backup is left. */
export function DeleteSummary({ target, details }: { target: EventSummary; details: EventDeleteDetails | null }) {
  const backup = details ? backupNote(details) : null;
  const compare = details?.backup?.compare ? compareSays(details.backup.compare, 'This event', 'Not in this backup') : null;
  return (
    <>
      {deleteNotes(target, details).map((l) => (
        <p key={l}>{l}</p>
      ))}
      {backup ? backup.found ? <p>{backup.text}</p> : <Callout kind="warn">{backup.text}</Callout> : null}
      {compare ? <CompareLines says={compare} /> : null}
    </>
  );
}

/** The line after a delete: done, and anything that is left to do. */
export function deletedSays(e: EventSummary, r: DeleteDone): string {
  const name = eventToDelete(e);
  const line = !r.cleared ? says('events.deletedLeftover') : !r.logged ? says('events.deletedNotLogged') : message('events.deleted').what;
  const text = line.replace('{event}', () => name);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Asks before an event is deleted: it says what is lost, and the admin code is typed again, as for a restore.
 * onGone reads the list again when the event was already gone.
 */
export function DeleteEvent({ target, state, onCancel, onDeleted, onGone }: { target: EventSummary; state?: OpenArenaState; onCancel: () => void; onDeleted: (says: string) => void; onGone: () => void }) {
  const { refresh } = useDesk();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [details, setDetails] = useState<EventDeleteDetails | null>(null);
  const [adminCode, setAdminCode] = useState('');
  useEffect(() => {
    const ac = new AbortController();
    fetchDeleteDetails(target.id, ac.signal)
      .then(setDetails)
      .catch(() => {
        if (!ac.signal.aborted) setProblem(says('events.deleteDetailsFailed'));
      });
    return () => ac.abort();
  }, [target.id]);
  const go = async () => {
    setBusy(true);
    setProblem(null);
    const r = await deleteEvent(target.id, adminCode, onGone);
    setAdminCode('');
    if (!r.ok) {
      setBusy(false);
      return setProblem(r.says);
    }
    void refresh();
    onDeleted(deletedSays(target, r));
  };
  return (
    <Modal
      title="Delete an event"
      onClose={onCancel}
      busy={busy}
      actions={
        <>
          <DialogStopAll {...(state ? { state } : {})} />
          <span className="spacer" />
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn danger" onClick={() => void go()} disabled={busy || !details || !adminCode}>
            Delete event
          </button>
        </>
      }
    >
      {problem ? <Problems items={[problem]} /> : null}
      <DeleteSummary target={target} details={details} />
      <Labeled label={says('events.deleteCode')}>
        <input className="input" type="password" autoComplete="off" value={adminCode} onChange={(e) => setAdminCode(e.target.value)} disabled={busy} />
      </Labeled>
      {busy ? (
        <p role="status" className="muted">
          Deleting the event.
        </p>
      ) : null}
    </Modal>
  );
}

/** What a person has to know before the restart that a switch ends with, or null. */
export function BeforeRestart({ done, onContinue }: { done: SwitchDone; onContinue: () => void }) {
  if (done.robotStop === 'unconfirmed') return <UnconfirmedStop backupMissing={done.backupMissing} onContinue={onContinue} />;
  return done.backupMissing ? (
    <Modal
      title="The event has no new backup"
      onClose={onContinue}
      actions={
        <button type="button" className="btn primary" onClick={onContinue}>
          Continue
        </button>
      }
    >
      <Callout kind="warn" role="alert">
        {done.backupMissing}
      </Callout>
    </Modal>
  ) : null;
}

/** True when BeforeRestart has something to show. */
export const waitsForPerson = (r: SwitchDone): boolean => r.robotStop === 'unconfirmed' || Boolean(r.backupMissing);

/** The robot did not confirm STOP. One way on: someone checked the robot. */
export function UnconfirmedStop({ onContinue, backupMissing }: { onContinue: () => void; backupMissing?: string | undefined }) {
  return (
    <Modal
      title="The robot did not confirm STOP"
      onClose={() => undefined}
      actions={
        <>
          <DialogStopAll />
          <span className="spacer" />
          {/* data-ack: the dialog opens with focus on itself, so a stray Enter never moves on. */}
          <button type="button" className="btn primary" data-ack onClick={onContinue}>
            I checked the robot, continue
          </button>
        </>
      }
    >
      <Callout kind="warn" role="alert">
        OpenArena sent STOP and turned robot control off, but the robot did not confirm that its OpMode ended. Treat the robot as live. Switch the robot off, or press STOP on its Driver Hub if one is paired, before anyone goes near it.
      </Callout>
      {backupMissing ? <Callout kind="warn">{backupMissing}</Callout> : null}
    </Modal>
  );
}

/** Pick an event to open. The open event is marked and has no button. */
export function OpenEventPicker({ desk, onPick, onCancel }: { desk: DeskInfo; onPick: (e: EventSummary) => void; onCancel: () => void }) {
  const { list, problem, reload } = useEventsList();
  const [deleting, setDeleting] = useState<EventSummary | null>(null);
  const [deleted, setDeleted] = useState<string | null>(null);
  const keep = useCallback(() => setDeleting(null), []);
  if (deleting) {
    return (
      <DeleteEvent
        target={deleting}
        onCancel={keep}
        onGone={reload}
        onDeleted={(line) => {
          setDeleting(null);
          setDeleted(line);
          reload();
        }}
      />
    );
  }
  return (
    <Modal
      title="Open an event"
      onClose={onCancel}
      wide
      actions={
        <>
          <DialogStopAll />
          <span className="spacer" />
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
        </>
      }
    >
      {problem ? <Problems items={[problem]} /> : null}
      {deleted ? <Callout role="status">{deleted}</Callout> : null}
      {list?.library && !list.library.enabled && list.library.pinnedSays ? <Callout>{list.library.pinnedSays}</Callout> : null}
      {list === null && !problem ? <p className="muted">Reading the events on this computer.</p> : null}
      {list !== null && list.events.length === 0 ? <p>No events on this computer yet. Use New event to set one up.</p> : null}
      {list !== null && list.events.length > 0 ? (
        <EventTable
          events={list.events}
          desk={desk}
          action={(e) =>
            e.current ? (
              <span className="badge ok">Open now</span>
            ) : (
              <div className="row" style={{ flexWrap: 'nowrap' }}>
                {/* data-ack on the row buttons: back from the delete dialog, the focus goes to Cancel. */}
                <button
                  type="button"
                  className="btn small"
                  data-ack
                  aria-label={`${e.status === 'setup' ? 'Finish setup' : 'Open'} ${e.name || e.shortName || 'event'}`}
                  disabled={cannotOpen(e)}
                  onClick={() => onPick(e)}
                >
                  {e.status === 'setup' ? 'Finish setup' : 'Open'}
                </button>
                <DeleteButton event={e} onClick={() => setDeleting(e)} />
              </div>
            )
          }
        />
      ) : null}
    </Modal>
  );
}

/**
 * The whole switch flow for one request: pick (when needed), confirm, the
 * unconfirmed STOP warning (when needed), then the planned restart.
 */
export function EventFlow({ request, state, desk, onClose }: { request: EventRequest; state: OpenArenaState; desk: DeskInfo; onClose: () => void }) {
  const [target, setTarget] = useState<EventSummary | null>(request.kind === 'open' ? (request.target ?? null) : null);
  const [needsPick, setNeedsPick] = useState(request.kind === 'open' && !request.target && !request.id);
  const [done, setDone] = useState<SwitchDone | null>(null);
  const { list } = useEventsList();

  // An id from Recent events: find its row, or fall back to the picker.
  useEffect(() => {
    if (request.kind !== 'open' || request.target || !request.id || !list) return;
    const found = list.events.find((e) => e.id === request.id) ?? null;
    if (found && !found.current && !cannotOpen(found)) setTarget(found);
    else setNeedsPick(true);
  }, [request, list]);

  const restart = async () => {
    if (!(await restartForSwitch())) onClose();
  };

  if (request.kind === 'delete') {
    return (
      <DeleteEvent
        target={request.target}
        state={state}
        onCancel={onClose}
        onGone={request.onGone}
        onDeleted={(line) => {
          onClose();
          request.onDeleted(line);
        }}
      />
    );
  }
  if (done) return <BeforeRestart done={done} onContinue={() => void restart()} />;
  if (request.kind === 'open' && needsPick && !target) return <OpenEventPicker desk={desk} onCancel={onClose} onPick={(e) => setTarget(e)} />;
  if (request.kind === 'open' && !target) return null;
  return (
    <ConfirmSwitch
      kind={request.kind}
      target={target}
      state={state}
      desk={desk}
      onCancel={onClose}
      onDone={(r) => {
        if (waitsForPerson(r)) setDone(r);
        else void restart();
      }}
    />
  );
}
