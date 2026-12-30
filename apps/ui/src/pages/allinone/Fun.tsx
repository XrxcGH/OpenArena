/**
 * Fun matches with robots at the desk: the card, the dialog, and the buttons of
 * the field console. A fun match never counts, runs once, and is taken off when
 * it is over. The core refuses what is not allowed (/api/fun/*) and says why.
 */

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { FUN_FORMATS, driversMissing, funDone, isFunMatch, matchName, readCrowd, says, type FunFormat, type FunId, type MatchRecord, type OpenArenaState } from '@openarena/domain';
import { coreNow } from '../../lib/coreClock.js';
import { timeOf } from '../../lib/time.js';
import { Callout } from '../../shell/pageKit.js';
import { Modal } from '../../shell/Modal.js';
import { Settle } from '../../shell/Settle.js';
import { notify } from '../../shell/toast.js';
import { useAction, usePoll } from './client.js';
import { EndEarlyButton } from './EndEarly.js';
import { LineupFields, fieldLabel, usePracticeShape, type PracticeShape } from './Practice.js';
import { Labeled, ReplyLine, sideLabel } from './parts.js';

/** What /api/fun says about each field. */
interface FunReply {
  ok: boolean;
  /** From the day plan. */
  planned: Array<{ title: string; count: number; from: number; to: number }>;
  fields: Record<string, { latest: { name: string; load: number; start: number } | null; endsAt: number | null }>;
}

const useFun = (on: boolean) => {
  const r = usePoll(on ? '/api/fun' : null, 1000) as unknown as FunReply | null;
  return r?.ok ? r : null;
};

/** The formats that are switched on for this event. */
const formatsOn = (state: OpenArenaState): FunFormat[] => {
  const on = readCrowd(state.event.settings?.crowd).fun ?? [];
  return FUN_FORMATS.filter((f) => on.includes(f.id));
};

/** The listed teams that said yes. */
const lenders = (state: OpenArenaState): string[] => state.teams.order.filter((t) => state.teams.lends?.includes(t));

/** The fun match on this field that another match may take off: one that does not run. */
export function funToCancel(state: OpenArenaState, fieldId: string): MatchRecord | null {
  const record = state.matches.byKey[state.matches.onField[fieldId] ?? ''];
  return record && isFunMatch(record.match) && record.state !== 'running' ? record : null;
}

export function FunCard({ state }: { state: OpenArenaState }) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const on = formatsOn(state).length > 0;
  const planned = useFun(on)?.planned ?? [];
  const zone = state.event.settings?.timeZone;
  if (!on) return null;
  return (
    <section className="card">
      <div className="card-head">
        <h2 className="card-title truncate">Fun match</h2>
      </div>
      <div className="card-body">
        <p>Other people drive the robots of teams that lend them. It never counts, and every screen shows Fun match.</p>
        <div className="aio-actions">
          <button type="button" className="btn primary" onClick={() => setOpen(true)}>
            Load a fun match
          </button>
          <button type="button" className="btn" onClick={() => setAsking(true)}>
            Teams that lend
          </button>
        </div>
        {planned.map((p) => (
          <p key={p.from}>{`In the day plan: ${p.title}, ${p.count === 1 ? 'one match' : `${p.count} matches`}, from about ${timeOf(p.from, zone, coreNow() < p.from - 12 * 3_600_000)}.`}</p>
        ))}
        <p className="aio-muted">{`${lenders(state).length} of ${state.teams.order.length} teams lend their robot.`}</p>
      </div>
      {asking ? <LendDialog state={state} onClose={() => setAsking(false)} /> : null}
      {open ? <FunDialog state={state} onClose={() => setOpen(false)} /> : null}
    </section>
  );
}

/** The answers of the team sheets. A tap is saved at once, and a team without one keeps its robot. */
export function LendDialog({ state, onClose }: { state: OpenArenaState; onClose: () => void }) {
  const act = useAction();
  const yes = lenders(state);
  return (
    <Modal
      title="Teams that lend their robot"
      onClose={onClose}
      actions={
        <button type="button" className="btn primary" onClick={onClose}>
          Done
        </button>
      }
    >
      <p>Tick a team only when its sheet says yes. A lent robot can be damaged, and its battery can be empty before its next match.</p>
      <div className="fun-lend">
        {state.teams.order.map((t) => (
          <label key={t} className="chip">
            <input type="checkbox" checked={yes.includes(t)} disabled={act.busy} onChange={(e) => void act.run('/api/fun/lends', { team: t, lends: e.target.checked })} />
            <span className="mono">{t}</span>
          </label>
        ))}
      </div>
      {state.teams.order.length === 0 ? <p className="aio-muted">The team list is empty.</p> : null}
      <ReplyLine reply={act.reply && !act.reply.ok ? act.reply : null} />
    </Modal>
  );
}

/** The dialog: the format, a field, and the teams that lend a robot. */
export function FunDialog({ state, onClose }: { state: OpenArenaState; onClose: () => void }) {
  const shape: PracticeShape | null = usePracticeShape(state.event.settings?.seasonPackId ?? null);
  const formats = formatsOn(state);
  const fields = state.event.settings?.fields ?? [];
  const [format, setFormat] = useState<FunId | ''>(formats[0]?.id ?? '');
  const [fieldId, setFieldId] = useState(fields.find((f) => !state.matches.onField[f.fieldId])?.fieldId ?? fields[0]?.fieldId ?? '1');
  const [slots, setSlots] = useState<Record<string, string[]>>({});
  const [noBackup, setNoBackup] = useState(false);
  const act = useAction();
  const latest = useFun(true)?.fields[fieldId]?.latest ?? null;
  const late = latest !== null && coreNow() > latest.load;
  const zone = state.event.settings?.timeZone;
  const { playoffs } = state;
  const backups = Boolean(playoffs?.selection.backupsAllowed && playoffs.bracket.published);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!shape || act.busy) return;
    const sides = shape.sides.map((s) => ({ id: s.id, teams: (slots[s.id] ?? []).map((t) => t.trim()).filter((t) => t !== '') }));
    const r = await act.run('/api/fun/open', { format, fieldId, sides, ...(noBackup ? { notInPool: sides.flatMap((s) => s.teams) } : {}) });
    if (r.ok) {
      notify(`${formats.find((f) => f.id === format)?.title ?? 'The fun match'} is loaded on ${fieldLabel(state, fieldId)}.`, 'ok');
      onClose();
    }
  };

  return (
    <Modal
      title="Fun match"
      onClose={onClose}
      busy={act.busy}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={act.busy}>
            Cancel
          </button>
          <button type="submit" form="fun-form" className="btn primary" disabled={act.busy || !shape || !format || late}>
            Load on the field
          </button>
        </>
      }
    >
      <form id="fun-form" onSubmit={(e) => void submit(e)}>
        <Labeled label="Which one">
          <select className="select" value={format} onChange={(e) => setFormat(e.target.value as FunId)}>
            {formats.map((f) => (
              <option key={f.id} value={f.id}>
                {f.title}
              </option>
            ))}
          </select>
        </Labeled>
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
        {!shape ? <p className="aio-muted">Reading the event's sides.</p> : <LineupFields teams={lenders(state)} shape={shape} slots={slots} onChange={setSlots} unlisted="No yes from this team." />}
        <p className="hint">{lenders(state).length > 0 ? 'Only teams that lend their robot. Their own driver stays beside it.' : 'No team lends its robot yet. Close this and press Teams that lend.'}</p>
        {backups ? (
          <label className="po-check">
            <input type="checkbox" checked={noBackup} onChange={(e) => setNoBackup(e.target.checked)} /> None of these teams can be called as a backup
          </label>
        ) : null}
        {latest ? <Callout kind={late ? 'warn' : 'info'}>{late ? `Too late for a fun match here. ${latest.name} is next, and it had to load by ${timeOf(latest.load, zone)}.` : `${latest.name} is next here. Load by ${timeOf(latest.load, zone)}, start by ${timeOf(latest.start, zone)}.`}</Callout> : null}
        <ReplyLine reply={act.reply && !act.reply.ok ? act.reply : null} />
      </form>
    </Modal>
  );
}

/** The field console's buttons for a fun match, in place of the scheduled-match buttons. */
export function FunActions({ state, record, blockers }: { state: OpenArenaState; record: MatchRecord; blockers: string[] }) {
  const act = useAction();
  const { matchKey: key, fieldId, sides } = record.match;
  const field = useFun(true)?.fields[fieldId];
  const zone = state.event.settings?.timeZone;
  const name = matchName(record.match);
  const emergency = Boolean(state.alerts.emergency);
  const over = funDone(record);
  const missing = driversMissing(record);
  const yes = lenders(state);
  const no = record.state === 'loaded' ? sides.flatMap((s) => s.teams).filter((t) => !yes.includes(t)) : [];
  const result = state.scoring.results[key];
  const winner = result?.result?.winner;
  const latest = field?.latest;
  // The card that loads it stands far below.
  const drivers = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    drivers.current?.scrollIntoView({ block: 'center' });
  }, [key]);

  const button = (label: string, path: string, primary = false, off = false) => (
    <button type="button" className={`btn${primary ? ' primary' : ''}`} disabled={act.busy || off} onClick={() => void act.run(path, { matchKey: key, ...(path === '/api/match/start' ? { stops: state.stops } : {}) })}>
      {label}
    </button>
  );
  return (
    <>
      {record.state === 'loaded' ? (
        <fieldset ref={drivers} className="aio-row fun-drivers">
          <legend>Own driver beside the robot, within reach of its stop</legend>
          {sides.flatMap((s) =>
            s.teams.map((t) => (
              <label key={t} className={`chip aio-side ${s.id}`}>
                <input type="checkbox" checked={!missing.includes(t)} disabled={act.busy} onChange={(e) => void act.run('/api/fun/drivers', { matchKey: key, team: t, there: e.target.checked })} />
                <strong>{sideLabel(s.id)}</strong> {t}
              </label>
            )),
          )}
        </fieldset>
      ) : null}
      {/* Start stands where Show the score stands later. */}
      <Settle on={`${key} ${record.state} ${over}`}>
        <div className="aio-actions">
          {record.state === 'loaded' ? (
            <>
              {button('Start match', '/api/match/start', true, emergency || missing.length > 0 || no.length > 0)}
              {button('Cancel the fun match', '/api/practice/discard')}
            </>
          ) : null}
          {record.state === 'running' ? (
            <>
              <EndEarlyButton name={name} busy={act.busy} onEnd={() => act.run('/api/match/end', { matchKey: key })} />
              <button type="button" className="btn stop" onClick={() => void act.run('/api/match/abort', { matchKey: key })}>
                Stop the match
              </button>
            </>
          ) : null}
          {!over && (record.state === 'scoring' || record.state === 'underReview') ? (
            <>
              {button('Show the score', '/api/fun/score', true, blockers.length > 0)}
              {button('End without a score', '/api/fun/end')}
            </>
          ) : null}
          {over ? button('Clear the field', '/api/practice/discard') : null}
        </div>
      </Settle>
      {record.state === 'loaded' && emergency ? <p className="aio-check fail">{says('emergency.blocksStart')}</p> : null}
      {no.map((t) => (
        <p key={t} className="aio-check fail">{`Team ${t} does not lend its robot any more. Cancel the fun match.`}</p>
      ))}
      {record.state === 'loaded' && latest ? <p className="aio-muted">{`Start by ${timeOf(latest.start, zone)}. ${latest.name} is next here.`}</p> : null}
      {record.state === 'running' ? <p className="aio-muted">Stop the match stops the clock and the screens. It does not stop the robots: their own drivers do.</p> : null}
      {!over && blockers.length > 0 && record.state !== 'loaded' && record.state !== 'running'
        ? blockers.map((b) => (
            <p key={b} className="aio-check fail">
              {b}
            </p>
          ))
        : null}
      {record.state === 'committed' ? (
        <p>{result?.result ? `${result.sides.map((s) => `${sideLabel(s.id)} ${s.score}`).join(', ')}. ${result.result.tie ? 'Tie.' : winner ? `${sideLabel(winner)} wins.` : ''}`.trim() : 'A side has no numbers, so no winner is shown.'}</p>
      ) : null}
      {record.state === 'aborted' ? <p>This fun match was stopped. It has no score.</p> : null}
      {field?.endsAt && record.state !== 'running' ? <p className="aio-muted">{`OpenArena takes it off at ${timeOf(field.endsAt, zone)}.`}</p> : null}
      <ReplyLine reply={act.reply && !act.reply.ok ? act.reply : null} />
    </>
  );
}

/** On the Robot control page: the robots of a fun match may still stand on a field, so robot control stays off until somebody looked. */
export function RobotsLeft({ state }: { state: OpenArenaState }) {
  const act = useAction();
  const left = Object.entries(state.robot.left ?? {}).filter(([fieldId]) => {
    const record = state.matches.byKey[state.matches.onField[fieldId] ?? ''];
    return !record || !isFunMatch(record.match) || funDone(record);
  });
  return (
    <>
      {left.map(([fieldId, title]) => (
        <Callout key={fieldId} kind="warn">
          <p>{`The robots of the ${title.toLowerCase()} may still be on ${fieldLabel(state, fieldId)}. Robot control stays off until they are away.`}</p>
          <button type="button" className="btn" disabled={act.busy} onClick={() => void act.run('/api/fun/cleared', { fieldId })}>
            Robots are off the field
          </button>
        </Callout>
      ))}
      <ReplyLine reply={act.reply && !act.reply.ok ? act.reply : null} />
    </>
  );
}
