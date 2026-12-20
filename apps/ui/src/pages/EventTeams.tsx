import { useEffect, useState } from 'react';
import { modeBadge, type HostKind } from '@fieldside/domain';
import type { PageProps } from './index.js';
import { get, useAction } from './allinone/client.js';
import { Labeled, ReplyLine, Section } from './allinone/parts.js';

interface PackChoice {
  packId: string;
  programId: string;
  gameName: string;
  seasonLabel: string;
  fictional: boolean;
}

const HOST_KINDS: Array<[HostKind, string]> = [
  ['groundworkInHouse', 'Groundwork in-house'],
  ['groundworkPublic', 'Groundwork public event'],
  ['teamHostedPractice', 'Team-hosted practice'],
  ['otherHost', 'Another host'],
];

/** Event settings, the field system mode, and the team list. */
export function EventTeamsPage({ state }: PageProps) {
  const current = state.event.settings;
  const [packs, setPacks] = useState<PackChoice[]>([]);
  const [form, setForm] = useState({
    name: current?.name ?? '',
    shortName: current?.shortName ?? '',
    eventKey: current?.eventKey ?? state.meta.eventKey ?? '',
    seasonPackId: current?.seasonPackId ?? '',
    hostKind: (current?.hostKind ?? 'groundworkInHouse') as HostKind,
    fields: current?.fields.map((f) => f.label).join(', ') ?? 'Field 1',
  });
  const [reason, setReason] = useState('');
  const [csv, setCsv] = useState('');
  const save = useAction();
  const mode = useAction();
  const teams = useAction();

  useEffect(() => {
    void get('/api/packs').then((r) => {
      if (r.ok) setPacks((r.packs as PackChoice[]) ?? []);
    });
  }, []);

  const pack = packs.find((p) => p.packId === form.seasonPackId);
  const fieldLabels = form.fields
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  return (
    <>
      <h2>Event and teams</h2>
      <Section title="Event settings">
        <div className="aio-row">
          <Labeled label="Event name">
            <input value={form.name} onChange={set('name')} />
          </Labeled>
          <Labeled label="Short name (12 characters)">
            <input value={form.shortName} maxLength={12} onChange={set('shortName')} />
          </Labeled>
          <Labeled label="Event key">
            <input value={form.eventKey} onChange={set('eventKey')} />
          </Labeled>
        </div>
        <div className="aio-row">
          <Labeled label="Season pack">
            <select value={form.seasonPackId} onChange={set('seasonPackId')}>
              <option value="">Choose a season pack</option>
              {packs.map((p) => (
                <option key={p.packId} value={p.packId}>
                  {p.gameName} ({p.seasonLabel}){p.fictional ? ', practice game' : ''}
                </option>
              ))}
            </select>
          </Labeled>
          <Labeled label="Host">
            <select value={form.hostKind} onChange={set('hostKind')}>
              {HOST_KINDS.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </Labeled>
          <Labeled label="Fields, separated by commas">
            <input value={form.fields} onChange={set('fields')} />
          </Labeled>
        </div>
        <div className="aio-actions">
          <button
            type="button"
            className="primary"
            disabled={save.busy}
            onClick={() =>
              void save.run('/api/event/settings', {
                name: form.name,
                shortName: form.shortName,
                eventKey: form.eventKey,
                seasonPackId: form.seasonPackId,
                programId: pack?.programId,
                hostKind: form.hostKind,
                fields: fieldLabels.map((label, i) => ({ fieldId: String(i + 1), label })),
              })
            }
          >
            Save event settings
          </button>
        </div>
        <ReplyLine reply={save.reply} done="Event settings saved." />
      </Section>

      <Section title="Field system mode">
        <p>
          Now: <strong>{modeBadge(state.mode.fieldMode, state.mode.fieldSystem)}</strong>
        </p>
        <p className="aio-muted">
          All-in-one: Fieldside schedules, times, and scores, and its results are the record. Linked: a field system runs the field and
          Fieldside only reads it. The mode changes only between matches, with a reason.
        </p>
        <div className="aio-row">
          <Labeled label="Reason for the change">
            <input value={reason} onChange={(e) => setReason(e.target.value)} size={48} />
          </Labeled>
          <button type="button" disabled={mode.busy || !reason.trim()} onClick={() => void mode.run('/api/event/mode', { fieldMode: 'allInOne', reason })}>
            Set all-in-one
          </button>
          <button type="button" disabled={mode.busy || !reason.trim()} onClick={() => void mode.run('/api/event/mode', { fieldMode: 'linked', reason })}>
            Set linked
          </button>
        </div>
        <ReplyLine reply={mode.reply} done="Mode changed." />
      </Section>

      <Section title={`Teams (${state.teams.order.length})`}>
        <p className="aio-muted">
          Paste a CSV with a header row. Columns: number, displayName, shortName, pronunciation, city, region, pitLocation. Only
          number is required. A notes column is skipped, so free text about people stays off the event record.
        </p>
        <Labeled label="Team list CSV">
          <textarea value={csv} onChange={(e) => setCsv(e.target.value)} spellCheck={false} />
        </Labeled>
        <div className="aio-actions">
          <label className="aio-muted">
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void f.text().then(setCsv);
              }}
            />
          </label>
          <button type="button" className="primary" disabled={teams.busy || !csv.trim()} onClick={() => void teams.run('/api/teams/import', { csv })}>
            Import teams
          </button>
        </div>
        <ReplyLine reply={teams.reply} done="Teams imported." />
        {state.teams.order.length > 0 ? (
          <table className="aio">
            <thead>
              <tr>
                <th>Number</th>
                <th>Name</th>
                <th>Short name</th>
                <th>City</th>
              </tr>
            </thead>
            <tbody>
              {state.teams.order.map((n) => {
                const t = state.teams.byNumber[n]!;
                return (
                  <tr key={n}>
                    <td className="num">{t.number}</td>
                    <td>{t.displayName}</td>
                    <td>{t.shortName}</td>
                    <td>{t.city ?? ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : null}
      </Section>
    </>
  );
}
