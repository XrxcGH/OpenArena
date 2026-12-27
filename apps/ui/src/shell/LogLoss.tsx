/** Results the event log lost, said openly: the notice over the pages people work on, and the question before a start. */

import { useEffect, useState } from 'react';
import { lossAsks, lossOpen, lossRestores, says, type DeskInfo } from '@openarena/domain';
import { useDesk } from '../desk.js';
import { hostLossAsk, lossAskStore } from '../lib/lossAsk.js';
import { useStore } from '../lib/store.js';
import { Modal } from './Modal.js';
import { Callout } from './pageKit.js';
import { logDamageNotes } from './status.js';
import { TwoYes } from './TwoYes.js';

/** The pages that show the notice. */
const PAGES_WITH_NOTICE = ['overview', 'matches', 'results', 'reports'];

export function LogLossNotice({ page }: { page: string }) {
  const { desk, go, refresh, toast } = useDesk();
  const [asking, setAsking] = useState(false);
  const open = (desk.health?.logDamage ?? []).filter(lossOpen);
  // The second yes may come from the head referee's tablet or another desk.
  const over = asking && open.length === 0;
  useEffect(() => {
    if (!over) return;
    setAsking(false);
    toast('The loss is on record.', 'ok');
  }, [over]);
  if (open.length === 0 || !PAGES_WITH_NOTICE.includes(page)) return null;
  const backup = open.find(lossRestores)?.backup ?? null;
  const lost = async (says: string) => {
    toast(says, 'ok');
    setAsking(false);
    await refresh();
  };
  return (
    <>
      <Callout kind="err" role="alert">
        {logDamageNotes(desk, true).map((n) => (
          <p key={n}>{n}</p>
        ))}
        <div className="actions">
          {backup && page !== 'reports' ? (
            <button type="button" className="btn" onClick={() => go('reports')}>
              Open this backup on Reports
            </button>
          ) : null}
          <button type="button" className="btn" onClick={() => setAsking(true)}>
            They are lost
          </button>
        </div>
      </Callout>
      {asking ? (
        <Modal
          title="Are these results lost?"
          onClose={() => setAsking(false)}
          actions={
            <button type="button" className="btn" onClick={() => setAsking(false)}>
              Keep the warning
            </button>
          }
        >
          <p>{lossNames(desk) ? `Missing: ${lossNames(desk)}.` : 'OpenArena does not know which results are missing.'} The warning goes away on every page. The matches stay without these results, unless you enter them again.</p>
          <p>OpenArena keeps the event log file and every backup.</p>
          <TwoYes kind="lostResults" timeZone={desk.event?.timeZone} onDecided={(says) => void lost(says)} />
        </Modal>
      ) : null}
    </>
  );
}

const lossNames = (desk: DeskInfo): string => [...new Set((desk.health?.logDamage ?? []).filter(lossOpen).flatMap((d) => d.missingMatches ?? []))].join(', ');

/** The one question before a start, over any page. */
export function LogLossAsk() {
  const ask = useStore(lossAskStore);
  const { desk, go } = useDesk();
  useEffect(() => hostLossAsk(), []);
  if (!ask) return null;
  const backup = (desk.health?.logDamage ?? []).find((d) => lossAsks(d) && d.backup)?.backup ?? null;
  return (
    <Modal
      title="Start without the lost results?"
      onClose={() => ask.answer(false)}
      actions={
        <>
          <button type="button" className="btn" onClick={() => ask.answer(false)}>
            Do not start yet
          </button>
          {backup ? (
            <button
              type="button"
              className="btn"
              onClick={() => {
                ask.answer(false);
                go('reports');
              }}
            >
              Open this backup on Reports
            </button>
          ) : null}
          <button type="button" className="btn warn" onClick={() => ask.answer(true)}>
            Start without them
          </button>
        </>
      }
    >
      <p>{ask.says}</p>
    </Modal>
  );
}

/** The line under the ready check. The list itself blocks nothing, but the core asks before a start while results are lost. */
export function readyHint(desk: DeskInfo, stop = 'Stop All'): string {
  return (desk.health?.logDamage ?? []).some(lossAsks) ? `The next match start asks about the event log first. This list never blocks ${stop} or Emergency.` : `This list never blocks a start, ${stop}, or Emergency.`;
}

/** The ready check's sentence about the event log, or null when there is nothing to say. The notice above it on Overview has the whole text. */
export function logLossSays(desk: DeskInfo): { tone: 'err' | 'warn'; says: string } | null {
  if ((desk.health?.logDamage ?? []).some(lossOpen)) {
    const names = lossNames(desk);
    return { tone: 'err', says: `${names ? `These results are missing or older: ${names}.` : 'The event log is damaged.'} The red notice on this page says what to do.` };
  }
  return desk.health?.backupsUnread ? { tone: 'warn', says: says('log.backupsNotCompared') } : null;
}
