/**
 * Practice matches: a match with no schedule, on any field, with any slot
 * left open. Practice never touches rankings, results, or exports, and every
 * screen says Practice. The core does the work (/api/practice/*); this file
 * holds the card, the dialog, the console buttons, and the discard confirm.
 *
 * Stop the match never asks to confirm. With robot control on, it sends Stop
 * All, which also stops the match.
 */

import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { PRACTICE_LINE, STATE_WORDS, isFunMatch, isPracticeMatch, matchName, says, type MatchRecord, type OpenArenaState } from '@openarena/domain';
import { requestPractice, takePracticeAsk, usePracticeAsk } from '../../lib/practice.js';
import { Callout } from '../../shell/pageKit.js';
import { Modal } from '../../shell/Modal.js';
import { Settle } from '../../shell/Settle.js';
import { notify } from '../../shell/toast.js';
import { stopAll } from '../robotApi.js';
import { get, useAction, type Reply } from './client.js';
import { EndEarlyButton } from './EndEarly.js';
import { Labeled, ReplyLine, sideLabel } from './parts.js';

/** Sides and slots from the event's program profile: 2 per side for FTC, 3 for FRC. Never a literal. */
export interface PracticeShape {
  sides: Array<{ id: string; label: string }>;
  teamsPerSide: number;
}

export function usePracticeShape(packId: string | null): PracticeShape | null {
  const [shape, setShape] = useState<PracticeShape | null>(null);
  useEffect(() => {
    let live = true;
    void get('/api/pack').then((r) => {
      if (live) setShape(r.ok ? ((r.practiceShape as PracticeShape | undefined) ?? null) : null);
    });
    return () => {
      live = false;
    };
  }, [packId]);
  return shape;
}

/** Practice matches still in state, oldest first. Discarded ones are gone. */
function practiceRecords(state: OpenArenaState): MatchRecord[] {
  return state.matches.order.map((k) => state.matches.byKey[k]!).filter((r) => isPracticeMatch(r.match) && !isFunMatch(r.match));
}

export function fieldLabel(state: OpenArenaState, fieldId: string): string {
  return state.event.settings?.fields.find((f) => f.fieldId === fieldId)?.label ?? `Field ${fieldId}`;
}

function sidesWords(record: MatchRecord): string {
  return record.match.sides.map((s) => `${sideLabel(s.id)} ${s.teams.length > 0 ? s.teams.join(' ') : 'open'}`).join(', ');
}

/** "Practice 4 is loaded on Field 1." from a reply that carries the new match key. */
function loadedToast(state: OpenArenaState, r: Reply, fieldId: string): void {
  const key = (r.result as { matchKey?: string } | undefined)?.matchKey ?? '';
  const n = /^pm(\d+)$/.exec(key)?.[1];
  notify(`${n ? `Practice ${n}` : 'The practice match'} is loaded on ${fieldLabel(state, fieldId)}.`, 'ok');
}

/** The card at the top of the Matches page. Also opens the dialog for Ctrl+Shift+P and the Event menu. */
export function PracticeCard({ state }: { state: OpenArenaState }) {
  const shape = usePracticeShape(state.event.settings?.seasonPackId ?? null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const asked = usePracticeAsk();
  useEffect(() => {
    if (takePracticeAsk()) setOpen(true);
  }, [asked]);
  const again = useAction();

  const all = practiceRecords(state);
  const last = all[all.length - 1];
  const lastFieldBusy = last ? Boolean(state.matches.onField[last.match.fieldId]) : true;
  const kept = all.filter((r) => r.state === 'posted').length;
  const discarded = state.practice?.discarded ?? 0;
  const counts = [kept > 0 ? `${kept} practice ${kept === 1 ? 'match' : 'matches'} kept.` : '', discarded > 0 ? `${discarded} discarded.` : ''].filter(Boolean).join(' ');

  const runLast = async () => {
    if (!last) return;
    const r = await again.run('/api/practice/open', { fieldId: last.match.fieldId, sides: last.match.sides.map((s) => ({ id: s.id, teams: s.teams })) });
    if (r.ok) loadedToast(state, r, last.match.fieldId);
  };

  return (
    <section className="card">
      <div className="card-head">
        <h2 className="card-title truncate">Practice match</h2>
      </div>
      <div className="card-body">
        <p>Run a match without a schedule. Practice results never count toward rankings or official results, and every screen shows Practice.</p>
        <div className="aio-actions">
          <button type="button" className="btn primary" onClick={() => setOpen(true)}>
            Start a practice match
          </button>
          <span className="kbd">Ctrl+Shift+P</span>
          {last && !lastFieldBusy ? (
            <button type="button" className="btn" disabled={again.busy} title={sidesWords(last)} onClick={() => void runLast()}>
              Run again with the last teams
            </button>
          ) : null}
        </div>
        {counts ? <p className="aio-muted">{counts}</p> : null}
        {again.reply && !again.reply.ok ? <ReplyLine reply={again.reply} /> : null}
      </div>
      {open ? <PracticeDialog state={state} shape={shape} onClose={close} /> : null}
    </section>
  );
}

/** One optional slot for each station of each side. `unlisted`: what a number that is not on the team list says. */
export function LineupFields({ state, shape, slots, onChange, unlisted }: { state: OpenArenaState; shape: PracticeShape; slots: Record<string, string[]>; onChange: (slots: Record<string, string[]>) => void; unlisted: string }) {
  const known = new Set(state.teams.order);
  return (
    <>
      {shape.sides.map((side) => (
        <fieldset key={side.id} className="aio-row">
          <legend>{`${side.label} alliance`}</legend>
          {Array.from({ length: shape.teamsPerSide }, (_, i) => {
            const value = slots[side.id]?.[i] ?? '';
            const wrong = value.trim() !== '' && !known.has(value.trim());
            return (
              <div key={i}>
                <Labeled label={`${side.label} ${i + 1}`}>
                  <input
                    className="input mono"
                    size={8}
                    inputMode="numeric"
                    placeholder="Open"
                    list="practice-teams"
                    value={value}
                    onChange={(e) => onChange({ ...slots, [side.id]: Object.assign([...(slots[side.id] ?? [])], { [i]: e.target.value }) })}
                  />
                </Labeled>
                {wrong ? <p className="hint">{unlisted}</p> : null}
              </div>
            );
          })}
        </fieldset>
      ))}
      <datalist id="practice-teams">
        {state.teams.order.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
    </>
  );
}

/** The dialog: a field, and one optional slot per station on each side. */
export function PracticeDialog({ state, shape, onClose }: { state: OpenArenaState; shape: PracticeShape | null; onClose: () => void }) {
  const fields = state.event.settings?.fields ?? [];
  const all = practiceRecords(state);
  const last = all[all.length - 1];
  const [fieldId, setFieldId] = useState(() => last?.match.fieldId ?? fields[0]?.fieldId ?? '1');
  const [slots, setSlots] = useState<Record<string, string[]>>({});
  const act = useAction();

  // Prefill with the last practice match's teams once the shape is known.
  useEffect(() => {
    if (!shape) return;
    setSlots(Object.fromEntries(shape.sides.map((s) => [s.id, Array.from({ length: shape.teamsPerSide }, (_, i) => last?.match.sides.find((x) => x.id === s.id)?.teams[i] ?? '')])));
  }, [shape]);

  const onFieldKey = state.matches.onField[fieldId] ?? null;
  const onFieldRecord = onFieldKey ? state.matches.byKey[onFieldKey] : undefined;
  const keepFirst = onFieldRecord && isPracticeMatch(onFieldRecord.match) && !isFunMatch(onFieldRecord.match) && onFieldRecord.state === 'committed' ? onFieldRecord : null;
  const n = shape ? shape.sides.length * shape.teamsPerSide : 0;

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!shape || act.busy) return;
    if (keepFirst) {
      const k = await act.run('/api/practice/keep', { matchKey: keepFirst.match.matchKey });
      if (!k.ok) return;
    }
    const sides = shape.sides.map((s) => ({ id: s.id, teams: (slots[s.id] ?? []).map((t) => t.trim()).filter((t) => t !== '') }));
    const r = await act.run('/api/practice/open', { fieldId, sides });
    if (r.ok) {
      loadedToast(state, r, fieldId);
      onClose();
    }
  };

  return (
    <Modal
      title="Practice match"
      onClose={onClose}
      busy={act.busy}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={act.busy}>
            Cancel
          </button>
          <button type="submit" form="practice-form" className="btn primary" disabled={act.busy || !shape}>
            Load on the field
          </button>
        </>
      }
    >
      <form id="practice-form" onSubmit={(e) => void submit(e)}>
        {fields.length > 1 ? (
          <Labeled label="Field">
            <select className="select" value={fieldId} onChange={(e) => setFieldId(e.target.value)}>
              {fields.map((f) => (
                <option key={f.fieldId} value={f.fieldId}>
                  {f.label}
                </option>
              ))}
            </select>
          </Labeled>
        ) : null}
        {!shape ? <p className="aio-muted">Reading the event's sides.</p> : null}
        {shape ? <LineupFields state={state} shape={shape} slots={slots} onChange={setSlots} unlisted="Not on the team list. It runs as typed." /> : null}
        {shape ? <p className="hint">{`Pick up to ${n} teams. Every slot is optional: leave one open to run without that robot.`}</p> : null}
        <Callout>Practice. Not an official result. It never changes rankings or results.</Callout>
        {keepFirst ? <Callout kind="warn">{`${matchName(keepFirst.match)} is kept and leaves the field when this one loads.`}</Callout> : null}
        <ReplyLine reply={act.reply && !act.reply.ok ? act.reply : null} />
      </form>
    </Modal>
  );
}

/** The confirm before a discard. The only confirm in practice: Stop the match, Stop All, and Emergency never ask. */
function DiscardDialog({ record, onClose, onDiscard, busy }: { record: MatchRecord; onClose: () => void; onDiscard: () => void; busy: boolean }) {
  return (
    <Modal
      title={`Discard ${matchName(record.match)}?`}
      onClose={onClose}
      busy={busy}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Keep it
          </button>
          <button type="button" className="btn warn" onClick={onDiscard} disabled={busy}>
            Yes, discard it
          </button>
        </>
      }
    >
      <p>It leaves the match list and every screen, with its scores. The event log keeps a line saying it was discarded. Rankings and results do not change.</p>
    </Modal>
  );
}

/** The field console's buttons for a practice match, in place of the scheduled-match buttons. */
export function PracticeActions({ state, record, blockers }: { state: OpenArenaState; record: MatchRecord; blockers: string[] }) {
  const act = useAction();
  const [discarding, setDiscarding] = useState(false);
  const closeDiscard = useCallback(() => setDiscarding(false), []);
  const key = record.match.matchKey;
  const robotOn = state.robot.setting.value !== 'off';
  const result = state.scoring.results[key];
  const emergency = Boolean(state.alerts.emergency);
  const whyId = useId();

  const runAgain = async () => {
    const r = await act.run('/api/practice/again', { matchKey: key });
    if (r.ok) loadedToast(state, r, record.match.fieldId);
  };
  const discard = async () => {
    const r = await act.run('/api/practice/discard', { matchKey: key });
    if (r.ok) {
      setDiscarding(false);
      notify(`${matchName(record.match)} is discarded.`, 'info');
    }
  };
  // Never confirms and is never disabled. With robot control on, Stop All stops the robot and the match together.
  const stop = () => {
    if (robotOn) {
      void stopAll().then((r) => (r.refused.length > 0 ? r.refused.forEach((why) => notify(why, 'err')) : notify(r.says, 'info')));
    } else {
      void act.run('/api/match/abort', { matchKey: key });
    }
  };

  const discardButton = (
    <button type="button" className="btn" disabled={act.busy} onClick={() => setDiscarding(true)}>
      Discard
    </button>
  );
  const resultLine = result
    ? `${result.sides.map((s) => `${sideLabel(s.id)} ${s.score}`).join(', ')}. ${result.result?.tie ? 'Tie.' : result.result?.winner ? `${sideLabel(result.result.winner)} wins.` : ''}`.trim()
    : '';

  return (
    <>
      {robotOn && (record.state === 'loaded' || record.state === 'running') ? (
        <p className="aio-muted">Robot control (experimental and unverified) is not linked to this practice clock. Stop the match also sends Stop All.</p>
      ) : null}
      {/* Start stands where Run again stood. */}
      <Settle on={`${key} ${record.state}`}>
      <div className="aio-actions">
        {record.state === 'loaded' ? (
          <>
            <button type="button" className="btn primary" disabled={act.busy || emergency} aria-describedby={emergency ? whyId : undefined} onClick={() => void act.run('/api/match/start', { matchKey: key, stops: state.stops })}>
              Start match
            </button>
            {discardButton}
          </>
        ) : null}
        {record.state === 'running' ? (
          <>
            <EndEarlyButton name={matchName(record.match)} busy={act.busy} onEnd={() => act.run('/api/match/end', { matchKey: key })} />
            <button type="button" className="btn stop" onClick={stop}>
              Stop the match
            </button>
          </>
        ) : null}
        {record.state === 'scoring' || record.state === 'underReview' ? (
          <>
            <button type="button" className="btn primary" disabled={act.busy || blockers.length > 0} onClick={() => void act.run('/api/review/commit', { matchKey: key })}>
              Show final score
            </button>
            <a className="btn" href="/s/ref/" target="_blank" rel="noreferrer">
              Open the head referee panel
            </a>
            {discardButton}
          </>
        ) : null}
        {record.state === 'committed' ? (
          <>
            <button type="button" className="btn primary" disabled={act.busy} onClick={() => void runAgain()}>
              Run again
            </button>
            <button type="button" className="btn" disabled={act.busy} onClick={() => requestPractice()}>
              New practice match
            </button>
            <button type="button" className="btn" disabled={act.busy} onClick={() => void act.run('/api/practice/keep', { matchKey: key })}>
              Keep and clear the field
            </button>
            {discardButton}
          </>
        ) : null}
        {record.state === 'aborted' ? (
          <>
            <button type="button" className="btn primary" disabled={act.busy} title="The stopped match is discarded." onClick={() => void runAgain()}>
              Run again
            </button>
            {record.startedAt !== null ? (
              <button type="button" className="btn" disabled={act.busy} onClick={() => void act.run('/api/match/resume', { matchKey: key })}>
                Score what was played
              </button>
            ) : null}
            {discardButton}
          </>
        ) : null}
      </div>
      </Settle>
      {record.state === 'loaded' && emergency ? (
        <p id={whyId} className="aio-check fail">
          {says('emergency.blocksStart')}
        </p>
      ) : null}
      {record.state === 'loaded' ? <p className="aio-muted">Practice starts without scorer tablets. Tablets that sign in can score it.</p> : null}
      {record.state === 'scoring' || record.state === 'underReview' ? (
        <>
          <p className="aio-muted">Missing entries count as zero in practice.</p>
          {blockers.map((b) => (
            <p key={b} className="aio-check fail">
              {b}
            </p>
          ))}
        </>
      ) : null}
      {record.state === 'committed' && resultLine ? <p>{resultLine}</p> : null}
      {record.state === 'committed' || record.state === 'posted' ? <p className="aio-muted">{PRACTICE_LINE}</p> : null}
      {record.state === 'aborted' ? <p>This practice match was stopped. Run again discards it.</p> : null}
      <ReplyLine reply={act.reply} />
      {discarding ? <DiscardDialog record={record} busy={act.busy} onClose={closeDiscard} onDiscard={() => void discard()} /> : null}
    </>
  );
}

/** "Field 1: Practice 4, loaded on the field". */
export function practiceTitle(label: string, record: MatchRecord): string {
  return `${label}: ${matchName(record.match)}, ${STATE_WORDS[record.state]}`;
}
