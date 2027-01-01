import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { says, type DeskInfo, type EventSummary } from '@openarena/domain';
import { useDesk } from '../desk.js';
import { keptLine } from '../lib/backupCompare.js';
import { dateRange, modeWord } from '../lib/labels.js';
import { AdminGate, PageHeader } from '../shell/AdminGate.js';
import { Problems } from '../shell/Modal.js';
import { Callout, Card, EmptyState, TableBox } from '../shell/pageKit.js';
import { setupRepairNotes } from '../shell/status.js';
import { fetchEvents, type EventsList } from './eventsApi.js';
import type { EventRequest } from './EventDialogs.js';
import { SimulateButton } from './SimulateDialog.js';

const LIST_FAILED = 'OpenArena could not read the events folder. Try again in a moment.';

/** The events list, read when a screen that shows it opens. */
export function useEventsList(): { list: EventsList | null; problem: string | null; reload: () => void } {
  const [list, setList] = useState<EventsList | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    fetchEvents(ac.signal)
      .then((l) => {
        setList(l);
        setProblem(null);
      })
      .catch(() => {
        if (!ac.signal.aborted) setProblem(LIST_FAILED);
      });
    return () => ac.abort();
  }, [n]);
  const reload = useCallback(() => setN((v) => v + 1), []);
  return { list, problem, reload };
}

function lastOpened(iso: string | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'Never' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/** The badges a row carries: still in setup, an unreadable settings file, or a key another event uses. */
export function rowBadges(e: EventSummary): ReactNode[] {
  const out: ReactNode[] = [];
  if (e.movedAside) out.push(<span key="aside" className="badge info">{says('events.movedAside')}</span>);
  if (e.status === 'setup') out.push(<span key="setup" className="badge warn">Setup not finished</span>);
  if (e.repairable) out.push(<span key="damaged" className="badge warn">Settings file damaged, repaired when opened</span>);
  else if (e.status === 'damaged') out.push(<span key="damaged" className="badge err">Cannot read its settings</span>);
  if (e.keyClash) out.push(<span key="clash" className="badge warn">Same key as another event</span>);
  return out;
}

/** True when a row cannot be opened: its settings cannot be read or repaired, or another event has its key. */
export const cannotOpen = (e: EventSummary): boolean => (e.status === 'damaged' && !e.repairable) || e.keyClash;

/** The folder to name with an event, when its name and dates or its key do not tell it from another one. */
export const folderNote = (e: EventSummary): string => ((e.name || e.shortName) && (e.sameName || e.keyClash || e.movedAside) ? `in the folder ${e.id}` : '');

/** A row's Delete button. The open event has none. */
export function DeleteButton({ event: e, onClick }: { event: EventSummary; onClick: () => void }) {
  const folder = folderNote(e);
  return (
    <button type="button" className="btn small danger" data-ack aria-label={`Delete ${e.name || e.shortName || `the event in the folder ${e.id}`}${folder ? `, ${folder}` : ''}`} onClick={onClick}>
      Delete
    </button>
  );
}

/** The events table, shared by the Events home and the Open an event dialog. `action` draws each row's last cell. */
export function EventTable({ events, desk, action }: { events: EventSummary[]; desk: DeskInfo; action: (e: EventSummary) => ReactNode }) {
  const program = (id: string) => desk.programs.find((p) => p.programId === id)?.displayName ?? (id || 'Not chosen');
  return (
    <TableBox>
      <table className="table events-table">
        <thead>
          <tr>
            <th scope="col">Event</th>
            <th scope="col">Key</th>
            <th scope="col">Dates</th>
            <th scope="col">Program</th>
            <th scope="col">Mode</th>
            <th scope="col">Last opened</th>
            <th scope="col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {events.map((e) => {
            const badges = rowBadges(e);
            const kept = keptLine(e);
            return (
              <tr key={e.id}>
                <td>
                  <div>{e.name || 'Not named yet'}</div>
                  {e.movedAside ? <div className="muted mono">{e.id}</div> : null}
                  {e.shortName ? <div className="muted">{e.shortName}</div> : null}
                  {badges.length > 0 ? <div className="row">{badges}</div> : null}
                  {kept ? <div className="muted">{kept}</div> : null}
                </td>
                <td className="mono">{e.eventKey || 'None yet'}</td>
                <td>{dateRange(e.startDate, e.endDate) || 'Not set'}</td>
                <td>{program(e.programId)}</td>
                <td>{e.fieldSystemMode ? <span className="badge info">{modeWord(e.fieldSystemMode)}</span> : <span className="muted">Not chosen</span>}</td>
                <td>{lastOpened(e.lastOpenedAt)}</td>
                <td>{action(e)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableBox>
  );
}

/**
 * The Events home: no event is open. Open one, or set up a new one. Stop All and
 * Emergency stay on the event bar above this page.
 */
export function EventsHome({ onRequest }: { onRequest: (r: EventRequest) => void }) {
  const { desk } = useDesk();
  const { list, problem, reload } = useEventsList();
  const [deleted, setDeleted] = useState<string | null>(null);
  const onDeleted = (line: string) => {
    setDeleted(line);
    reload();
  };
  const adminSet = desk.adminCode.set;
  const events = list?.events ?? [];
  const root = list?.library?.root ?? desk.library?.root ?? null;

  const content = (
    <Card title="On this computer">
      {problem ? <Problems items={[problem]} /> : null}
      {deleted ? <Callout role="status">{deleted}</Callout> : null}
      {list === null && !problem ? <p className="muted">Reading the events on this computer.</p> : null}
      {list !== null && events.length === 0 ? (
        <EmptyState
          icon="event"
          title="No events on this computer yet"
          actions={
            <button type="button" className="btn primary" onClick={() => onRequest({ kind: 'new' })}>
              New event
            </button>
          }
        >
          Set up an event to run matches, scoring, and screens from this computer.
          {adminSet ? null : <> The first event also sets the admin code for this computer.</>}
        </EmptyState>
      ) : null}
      {events.length > 0 ? (
        <EventTable
          events={events}
          desk={desk}
          action={(e) => (
            <div className="row" style={{ flexWrap: 'nowrap' }}>
              <button
                type="button"
                className="btn small"
                aria-label={`${e.status === 'setup' ? 'Finish setup' : 'Open'} ${e.name || e.shortName || 'event'}`}
                disabled={cannotOpen(e)}
                title={cannotOpen(e) ? 'This event cannot open until its problem is fixed.' : undefined}
                onClick={() => onRequest({ kind: 'open', target: e })}
              >
                {e.status === 'setup' ? 'Finish setup' : 'Open'}
              </button>
              {e.current ? null : <DeleteButton event={e} onClick={() => onRequest({ kind: 'delete', target: e, onDeleted, onGone: reload })} />}
            </div>
          )}
        />
      ) : null}
      {root ? <p className="hint">Event folders live in {root}.</p> : null}
    </Card>
  );

  return (
    <>
      <PageHeader title="Events" sub="Events on this computer. Open one to run it, or set up a new one.">
        <SimulateButton />
        {/* An empty list has its own button. */}
        {list !== null && events.length === 0 && (!adminSet || desk.session?.role === 'admin') ? null : (
          <button type="button" className="btn primary" onClick={() => onRequest({ kind: 'new' })} disabled={adminSet && desk.session?.role !== 'admin'}>
            New event
          </button>
        )}
      </PageHeader>
      {setupRepairNotes(desk).map((n) => (
        <Callout key={n} kind="err" role="alert">
          {n}
        </Callout>
      ))}
      {desk.library?.openFailed ? (
        <Callout kind="err" role="alert">
          {desk.library.openFailed}
        </Callout>
      ) : null}
      {adminSet ? (
        <AdminGate standalone what="open, close, set up, or delete events">
          {content}
        </AdminGate>
      ) : (
        content
      )}
    </>
  );
}
