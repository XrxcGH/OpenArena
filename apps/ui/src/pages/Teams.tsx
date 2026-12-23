import { useEffect, useState } from 'react';
import { TEAM_CSV_COLUMNS, duplicateNumbers, emptyTeam, says, teamsToCsv, type Team } from '@openarena/domain';
import { post, useDesk } from '../desk.js';
import { setupKey, useKept } from '../lib/kept.js';
import { pitByTeam, usePits, type PitsView } from '../lib/pits.js';
import { AdminGate, PageHeader } from '../shell/AdminGate.js';
import { DialogStopAll } from '../shell/FieldKeys.js';
import { Modal, Problems } from '../shell/Modal.js';
import { Icon } from '../shell/icons.js';
import { Card, TableBox } from '../shell/pageKit.js';
import { get } from './allinone/client.js';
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
        {desk.teams.length > 0 ? (
          <button
            type="button"
            className="btn"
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
        ) : null}
      </PageHeader>
      <AdminGate what="change the team list" standalone>
        <Card title="Import from CSV">
          <TeamImport />
        </Card>
        <TeamTable />
      </AdminGate>
    </>
  );
}

/** Asks before teams that have a pit leave the list. The pits are free after it. */
function LosePitsDialog({ says: text, items, busy, onYes, onClose }: { says: string; items: string[]; busy: boolean; onYes: () => void; onClose: () => void }) {
  return (
    <Modal
      title="Free these pits?"
      onClose={onClose}
      busy={busy}
      actions={
        <>
          <DialogStopAll />
          <span className="spacer" />
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Go back
          </button>
          <button type="button" className="btn warn" disabled={busy} onClick={onYes}>
            Remove and free the pits
          </button>
        </>
      }
    >
      <p>{text}</p>
      <ul>
        {items.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </Modal>
  );
}

/** Paste, drop, or open a CSV. Unknown columns are refused by name, before any row is read. */
export function TeamImport() {
  const { desk, refresh, toast } = useDesk();
  const [csv, setCsv] = useKept(setupKey(desk, 'teams'), () => '');
  const bridge = typeof window === 'undefined' ? undefined : window.openarena?.desktop;
  const openCsv = async () => {
    const r = await bridge?.openCsv?.();
    if (r?.ok) setCsv(r.text);
    else if (r?.says) toast(r.says, 'warn');
  };
  // A browser's file window blocks the whole window, and Stop All with it, so a file is dropped on the page instead.
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      const f = e.dataTransfer?.files[0];
      if (!f) return;
      e.preventDefault();
      if (f.size > 1024 * 1024) return toast('That file is too large for a team list.', 'warn');
      void f.text().then(setCsv, () => toast('OpenArena could not read that file.', 'warn'));
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, [toast]);
  const [replace, setReplace] = useKept(setupKey(desk, 'teamsReplace'), () => false);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [losing, setLosing] = useState<{ says: string; items: string[] } | null>(null);
  const program = desk.programs.find((p) => p.programId === desk.event?.programId);
  const submit = async (allowLosing = false) => {
    setBusy(true);
    const r = await post<{ imported: number; says?: string }>('/api/teams/import', { csv, replace, ...(allowLosing ? { allowLosing } : {}) });
    setBusy(false);
    if (!r.ok && r.code === 'confirm') return setLosing({ says: r.says, items: r.problems ?? [] });
    setLosing(null);
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    setProblems([]);
    setCsv('');
    setReplace(false);
    toast(`Imported ${r.imported} teams.${r.says ? ` ${r.says}` : ''}`);
    await refresh();
  };
  return (
    <>
      {losing ? <LosePitsDialog says={losing.says} items={losing.items} busy={busy} onYes={() => void submit(true)} onClose={() => setLosing(null)} /> : null}
      <p className="hint">
        Columns: {TEAM_CSV_COLUMNS.join(', ')}. Only number is required. {program ? program.teamNumberRule : ''} The first line names the columns, for example{' '}
        <span className="mono">number,displayName</span>. Paste the list, or drop a CSV file on this page.
      </p>
      <Problems items={problems.slice(0, 8)} />
      <div className="field-row">
        <label htmlFor="team-csv">CSV</label>
        <textarea id="team-csv" className="textarea mono" rows={6} value={csv} onChange={(e) => setCsv(e.target.value)} />
      </div>
      <div className="actions">
        {bridge?.openCsv ? (
          <button type="button" className="btn" onClick={() => void openCsv()}>
            Open a file
          </button>
        ) : null}
        <label className="checkbox">
          <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
          Replace the whole list (otherwise teams merge by number)
        </label>
        <span className="spacer" />
        <button type="button" className="btn primary" disabled={busy || !csv.trim()} onClick={() => void submit()}>
          Import
        </button>
      </div>
    </>
  );
}

function TeamTable() {
  const { desk, refresh, toast } = useDesk();
  const [rows, setRows] = useState<Team[]>(desk.teams);
  const [dirty, setDirty] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const { pits, problem: noPits } = usePits();
  const [losing, setLosing] = useState<string[] | null>(null);
  const pitOf = pitByTeam(pits);
  useEffect(() => {
    if (!dirty) setRows(desk.teams);
  }, [desk.teams, dirty]);
  const edit = (i: number, patch: Partial<Team>) => {
    setDirty(true);
    setRows((r) => r.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  };
  const dup = duplicateNumbers(rows);
  const save = async (allowLosing = false) => {
    setBusy(true);
    if (!allowLosing) {
      // Read again, so a team placed a moment ago is named too.
      const now = await get('/api/pits');
      const kept = new Set(rows.map((t) => t.number.trim()));
      const lost = [...pitByTeam(now.ok ? (now.pits as PitsView) : pits)].filter(([t]) => !kept.has(t));
      if (lost.length > 0) {
        setBusy(false);
        return setLosing(lost.map(([t, c]) => `Team ${t} would lose pit ${c.label}.`));
      }
    }
    const r = await post('/api/teams/save', { teams: rows, ...(allowLosing ? { allowLosing } : {}) });
    setBusy(false);
    if (!r.ok && r.code === 'confirm') return setLosing(r.problems ?? [r.says]);
    setLosing(null);
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    setProblems([]);
    setDirty(false);
    toast(says('setup.saved'));
    await refresh();
  };
  // With a pit layout the pit comes from the Pits page. The typed pit stays in the list, out of sight.
  const typedPit = pits ? pits.areas.length === 0 : noPits !== null;
  const cols = ['number', 'displayName', 'shortName', 'pronunciation', 'city', 'pitLocation', 'notes'] as const;
  const addRow = () => {
    setDirty(true);
    setRows((r) => [...r, emptyTeam('', desk.event?.programId ?? '')]);
  };
  return (
    <Card
      title="Team list"
      actions={
        rows.length > 0 ? (
          <button type="button" className="btn ghost small" onClick={addRow}>
            <Icon name="plus" size={14} />
            Add a team
          </button>
        ) : null
      }
    >
      <Problems items={[...problems, ...(dup.length ? [`Team ${dup.join(', ')} appear more than once.`] : [])]} />
      <TableBox
        empty={
          rows.length === 0
            ? {
                icon: 'teams',
                title: 'No teams yet',
                hint: 'Import a CSV or add teams one at a time. Team numbers and team names only.',
                actions: (
                  <button type="button" className="btn" onClick={addRow}>
                    Add a team
                  </button>
                ),
              }
            : null
        }
      >
        <table className="table">
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c}>{COLUMN_LABELS[c]}</th>
              ))}
              <th className="actions" aria-label="Remove" />
            </tr>
          </thead>
          <tbody>
            {rows.map((t, i) => (
              <tr key={i}>
                {cols.map((c) => (
                  <td key={c}>
                    {c === 'pitLocation' && !typedPit ? (
                      <span className="mono">{pitOf.get(t.number)?.label ?? (pits ? <span className="muted">None</span> : null)}</span>
                    ) : (
                      <input className={`input${c === 'number' ? ' mono' : ''}`} aria-label={`${COLUMN_LABELS[c]}, row ${i + 1}`} value={t[c]} maxLength={c === 'notes' ? 200 : 80} style={c === 'number' ? { width: '9ch' } : undefined} onChange={(e) => edit(i, { [c]: e.target.value } as Partial<Team>)} />
                    )}
                  </td>
                ))}
                <td className="actions">
                  <button type="button" className="btn ghost icon small" aria-label={`Remove team ${t.number}`} title="Remove" onClick={() => {
                    setDirty(true);
                    setRows((r) => r.filter((_x, j) => j !== i));
                  }}>
                    <Icon name="x" size={14} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableBox>
      {losing ? (
        <LosePitsDialog
          says={`${losing.length} ${losing.length === 1 ? 'team that has a pit is' : 'teams that have a pit are'} no longer on the list.`}
          items={losing}
          busy={busy}
          onYes={() => void save(true)}
          onClose={() => setLosing(null)}
        />
      ) : null}
      {dirty ? (
        <div className="actions">
          <span className="hint">Unsaved changes</span>
          <span className="spacer" />
          <button type="button" className="btn" disabled={busy} onClick={() => {
            setDirty(false);
            setRows(desk.teams);
            setProblems([]);
          }}>
            Undo changes
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
            Save teams
          </button>
        </div>
      ) : null}
    </Card>
  );
}
