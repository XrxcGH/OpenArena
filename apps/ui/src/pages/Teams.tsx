import { useEffect, useState } from 'react';
import { TEAM_CSV_COLUMNS, duplicateNumbers, emptyTeam, says, teamsToCsv, type Team } from '@openarena/domain';
import { post, useDesk } from '../desk.js';
import { AdminGate, PageHeader } from '../shell/AdminGate.js';
import { Problems } from '../shell/Modal.js';
import { EmptyState } from '../shell/pageKit.js';
import type { PageProps } from './index.js';

const COLUMN_LABELS: Record<string, string> = {
  number: 'Number',
  displayName: 'Team name',
  shortName: 'Short name',
  pronunciation: 'Say it as',
  city: 'City',
  region: 'Region',
  pitLocation: 'Pit',
  notes: 'Desk notes (private)',
};

export function TeamsPage(_props: PageProps) {
  const { desk } = useDesk();
  return (
    <>
      <PageHeader title="Teams" sub={`${desk.teams.length} teams. Team numbers and team names only: no people, contacts, or photos.`}>
        <button
          type="button"
          className="btn"
          disabled={desk.teams.length === 0}
          onClick={() => {
            const blob = new Blob([teamsToCsv(desk.teams)], { type: 'text/csv' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `${desk.event?.eventKey ?? 'event'}-teams.csv`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
          }}
        >
          Export CSV
        </button>
      </PageHeader>
      <AdminGate what="change the team list">
        <div className="col" style={{ gap: 16 }}>
          <section className="panel" style={{ maxWidth: 820 }}>
            <div className="panel-head">Import from CSV</div>
            <TeamImport />
          </section>
          <TeamTable />
        </div>
      </AdminGate>
    </>
  );
}

/** Paste or open a CSV. Unknown columns are refused by name, before any row is read. */
export function TeamImport() {
  const { desk, refresh, toast } = useDesk();
  const [csv, setCsv] = useState('');
  const [replace, setReplace] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const program = desk.programs.find((p) => p.programId === desk.event?.programId);
  const submit = async () => {
    setBusy(true);
    const r = await post<{ imported: number }>('/api/teams/import', { csv, replace });
    setBusy(false);
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    setProblems([]);
    setCsv('');
    toast(`Imported ${r.imported} teams.`);
    await refresh();
  };
  return (
    <div>
      <p className="hint">
        Columns: {TEAM_CSV_COLUMNS.join(', ')}. Only number is required. {program ? program.teamNumberRule : ''}
      </p>
      <Problems items={problems.slice(0, 8)} />
      <div className="field-row">
        <label htmlFor="team-csv">CSV</label>
        <textarea id="team-csv" className="textarea mono" rows={6} value={csv} placeholder={'number,displayName\n99901,Gear Heads'} onChange={(e) => setCsv(e.target.value)} />
      </div>
      <div className="actions">
        <label className="btn">
          Open a file
          <input
            type="file"
            accept=".csv,text/csv"
            className="sr-only"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) setCsv(await f.text());
              e.target.value = '';
            }}
          />
        </label>
        <label className="row">
          <input type="checkbox" className="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
          Replace the whole list (otherwise teams merge by number)
        </label>
        <span className="spacer" />
        <button type="button" className="btn primary" disabled={busy || !csv.trim()} onClick={() => void submit()}>
          Import
        </button>
      </div>
    </div>
  );
}

function TeamTable() {
  const { desk, refresh, toast } = useDesk();
  const [rows, setRows] = useState<Team[]>(desk.teams);
  const [dirty, setDirty] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!dirty) setRows(desk.teams);
  }, [desk.teams, dirty]);
  const edit = (i: number, patch: Partial<Team>) => {
    setDirty(true);
    setRows((r) => r.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  };
  const dup = duplicateNumbers(rows);
  const save = async () => {
    setBusy(true);
    const r = await post('/api/teams/save', { teams: rows });
    setBusy(false);
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    setProblems([]);
    setDirty(false);
    toast(says('setup.saved'));
    await refresh();
  };
  const cols = ['number', 'displayName', 'shortName', 'pronunciation', 'city', 'pitLocation', 'notes'] as const;
  return (
    <section className="card">
      <div className="card-head">
        Team list
        <span className="spacer" />
        <button type="button" className="btn ghost" onClick={() => {
          setDirty(true);
          setRows((r) => [...r, emptyTeam('', desk.event?.programId ?? '')]);
        }}>
          Add a team
        </button>
      </div>
      <div className="card-body">
        <Problems items={[...problems, ...(dup.length ? [`Team ${dup.join(', ')} appear more than once.`] : [])]} />
        {rows.length === 0 ? (
          <EmptyState compact icon="teams" title="No teams yet">
            Import a CSV or add teams one at a time. Team numbers and team names only.
          </EmptyState>
        ) : (
          <div className="table-box">
            <table className="table">
              <thead>
                <tr>
                  {cols.map((c) => (
                    <th key={c}>{COLUMN_LABELS[c]}</th>
                  ))}
                  <th aria-label="Remove" />
                </tr>
              </thead>
              <tbody>
                {rows.map((t, i) => (
                  <tr key={i}>
                    {cols.map((c) => (
                      <td key={c}>
                        <input className={`input${c === 'number' ? ' mono' : ''}`} aria-label={`${COLUMN_LABELS[c]}, row ${i + 1}`} value={t[c]} maxLength={c === 'notes' ? 200 : 80} style={c === 'number' ? { width: '9ch' } : undefined} onChange={(e) => edit(i, { [c]: e.target.value } as Partial<Team>)} />
                      </td>
                    ))}
                    <td>
                      <button type="button" className="btn ghost" aria-label={`Remove team ${t.number}`} onClick={() => {
                        setDirty(true);
                        setRows((r) => r.filter((_x, j) => j !== i));
                      }}>
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="actions" style={{ marginTop: 12 }}>
          {dirty ? <span className="hint">Unsaved changes</span> : null}
          <span className="spacer" />
          <button type="button" className="btn" disabled={!dirty || busy} onClick={() => {
            setDirty(false);
            setRows(desk.teams);
            setProblems([]);
          }}>
            Undo changes
          </button>
          <button type="button" className="btn primary" disabled={!dirty || busy} onClick={() => void save()}>
            Save teams
          </button>
        </div>
      </div>
    </section>
  );
}
