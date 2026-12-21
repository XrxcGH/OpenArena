import { useEffect, useState } from 'react';
import type { DeskInfo, EventSummary, OpenArenaState } from '@openarena/domain';
import { DialogStopAll } from '../shell/FieldKeys.js';
import { Modal, Problems } from '../shell/Modal.js';
import { Callout } from '../shell/pageKit.js';
import { cannotOpen, EventTable, useEventsList } from './EventsHome.js';
import { restartForSwitch, switchEvent, type SwitchDone } from './eventsApi.js';

/** What the person asked for: open (a picked event, an id from Recent events, or the picker), a new event, or close. */
export type EventRequest = { kind: 'open'; target?: EventSummary; id?: string } | { kind: 'new' } | { kind: 'close' };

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
    for (const [key, r] of Object.entries(state.matches.byKey)) {
      if (r?.state === 'running') warn.push(`Match ${key} is running. Stop All aborts it. When this event is open again, a head referee decides whether to replay it.`);
      else if (r?.state === 'loaded') info.push(`Match ${key} is loaded. It waits, as it is, until this event is open again.`);
    }
  }
  return { lines, warn, info, blocked: state.alerts.emergency ? EMERGENCY_BLOCKS : null };
}

/** C: one confirm dialog for open, close, and new. */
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
  const targetName = target ? target.name || target.shortName || 'an event still in setup' : 'the event';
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
      {busy ? (
        <p role="status" className="muted">
          {BUSY_SAYS}
        </p>
      ) : null}
    </Modal>
  );
}

/** D: the robot did not confirm STOP. One way on: someone checked the robot. */
export function UnconfirmedStop({ onContinue }: { onContinue: () => void }) {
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
    </Modal>
  );
}

/** B: pick an event to open. The open event is marked and has no button. */
export function OpenEventPicker({ desk, onPick, onCancel }: { desk: DeskInfo; onPick: (e: EventSummary) => void; onCancel: () => void }) {
  const { list, problem } = useEventsList();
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
              <button
                type="button"
                className="btn small"
                aria-label={`${e.status === 'setup' ? 'Finish setup' : 'Open'} ${e.name || e.shortName || 'event'}`}
                disabled={cannotOpen(e)}
                onClick={() => onPick(e)}
              >
                {e.status === 'setup' ? 'Finish setup' : 'Open'}
              </button>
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
  const [unconfirmed, setUnconfirmed] = useState(false);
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

  if (unconfirmed) return <UnconfirmedStop onContinue={() => void restart()} />;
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
        if (r.robotStop === 'unconfirmed') setUnconfirmed(true);
        else void restart();
      }}
    />
  );
}
