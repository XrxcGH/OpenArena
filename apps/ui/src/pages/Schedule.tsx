import { useState } from 'react';
import { says, type ScheduleDraft, type ScheduleRequest } from '@fieldside/domain';
import { pendingApi, useDesk } from '../desk.js';
import { AdminGate, PageHeader } from '../shell/AdminGate.js';
import { Problems } from '../shell/Modal.js';
import type { PageProps } from './index.js';

/**
 * Schedule setup. The generator lives in another lane; this page builds the
 * typed ScheduleRequest now and calls the pending route, which answers "not
 * built yet" until that lane lands. A linked event takes its schedule from
 * the field system instead.
 */
export function SchedulePage({ state }: PageProps) {
  const { desk } = useDesk();
  const event = desk.event!;
  const [matchesPerTeam, setMatchesPerTeam] = useState(5);
  const [cycleMin, setCycleMin] = useState(7);
  const [startAt, setStartAt] = useState(`${event.startDate}T10:00`);
  const [minGap, setMinGap] = useState(1);
  const [problems, setProblems] = useState<string[]>([]);
  const [draft, setDraft] = useState<ScheduleDraft | null>(null);
  const [busy, setBusy] = useState(false);

  const request = (): ScheduleRequest => ({
    level: 'qualification',
    teams: desk.teams.map((t) => t.number),
    matchesPerTeam,
    fieldIds: event.fields.map((f) => f.fieldId),
    cycleTimeSec: Math.round(cycleMin * 60),
    startAt: new Date(startAt).toISOString(),
    breaks: [],
    minGapMatches: minGap,
    seed: `${event.eventKey}-${Date.now().toString(36)}`,
  });

  const generate = async () => {
    setBusy(true);
    const r = await pendingApi.generateSchedule(request());
    setBusy(false);
    if (!r.ok) return setProblems([r.says]);
    setProblems([]);
    setDraft(r.draft);
  };

  const quals = state.matches.order.filter((k) => state.matches.byKey[k]?.match.level === 'qualification');

  return (
    <>
      <PageHeader title="Schedule" sub={`${quals.length} qualification matches published.`} />
      {event.fieldSystemMode === 'linked' ? (
        <div className="notice">In linked mode the schedule comes from the field system. Fieldside shows it as it arrives.</div>
      ) : (
        <AdminGate what="make a schedule">
          <section className="panel" style={{ maxWidth: 820 }}>
            <div className="panel-head">Generate qualification matches</div>
            <div className="notice warn">{says('beta.notBuilt')}</div>
            <Problems items={problems} />
            <div className="field-grid">
              <div className="field-row">
                <label htmlFor="sc-mpt">Matches per team</label>
                <input id="sc-mpt" className="input" type="number" min={1} max={20} value={matchesPerTeam} onChange={(e) => setMatchesPerTeam(Number(e.target.value))} />
              </div>
              <div className="field-row">
                <label htmlFor="sc-cycle">Cycle time (minutes)</label>
                <input id="sc-cycle" className="input" type="number" min={2} max={30} step={0.5} value={cycleMin} onChange={(e) => setCycleMin(Number(e.target.value))} />
              </div>
              <div className="field-row">
                <label htmlFor="sc-start">First match</label>
                <input id="sc-start" className="input" type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} />
              </div>
              <div className="field-row">
                <label htmlFor="sc-gap">Matches between a team's appearances, at least</label>
                <input id="sc-gap" className="input" type="number" min={0} max={10} value={minGap} onChange={(e) => setMinGap(Number(e.target.value))} />
              </div>
            </div>
            <p className="hint">
              {desk.teams.length} teams on {event.fields.length} {event.fields.length === 1 ? 'field' : 'fields'}.
            </p>
            <div className="actions">
              <span className="spacer" />
              <button type="button" className="btn primary" disabled={busy || desk.teams.length < 2} onClick={() => void generate()}>
                Generate a draft
              </button>
            </div>
            {draft ? (
              <ul>
                {draft.quality.map((q) => (
                  <li key={q.rule} className={q.passed ? 'text-go' : 'text-warn'}>
                    {q.says}
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        </AdminGate>
      )}
    </>
  );
}
