import { useEffect, useRef, useState, type ReactNode } from 'react';
import { TEAM_COLUMN_LABELS, duplicateNumbers, emptyTeam, says, teamsToCsv, type Team } from '@openarena/domain';
import { post, useDesk } from '../desk.js';
import { setupKey, useKept } from '../lib/kept.js';
import { pitByTeam, usePits, type PitsView } from '../lib/pits.js';
import { mergeTeamEdits } from '../lib/teamMerge.js';
import { get } from './allinone/client.js';
import { AdminGate, PageHeader } from '../shell/AdminGate.js';
import { DialogStopAll } from '../shell/FieldKeys.js';
import { Modal, Problems } from '../shell/Modal.js';
import { Icon } from '../shell/icons.js';
import { Card, TableBox } from '../shell/pageKit.js';
import { Settle, useSettling } from '../shell/Settle.js';
import type { PageProps } from './index.js';

const COLUMN_LABELS: Record<string, string> = { ...TEAM_COLUMN_LABELS, notes: 'Desk notes (private)' };

export function TeamsPage(_props: PageProps) {
  const { desk, toast } = useDesk();
  // Read once, so the import card never moves under a press of Import.
  const [listFirst] = useState(desk.teams.length > 0);
  const exportCsv = async () => {
    // With a pit layout the pit comes from it, as in the table below.
    const r = await get('/api/pits');
    if (!r.ok) return toast(`${r.says ?? 'OpenArena could not read the pits.'} The team list was not exported.`, 'warn');
    const pits = r.pits as PitsView;
    const pitOf = pits.areas.length > 0 ? pitByTeam(pits) : null;
    // The mark at the front tells Excel on Windows that the text is UTF-8, so accented names read right.
    const blob = new Blob(['\ufeff', teamsToCsv(pitOf ? desk.teams.map((t) => ({ ...t, pitLocation: pitOf.get(t.number)?.label ?? '' })) : desk.teams)], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${desk.event?.eventKey ?? 'event'}-teams.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <>
      <PageHeader title="Teams" sub={`${desk.teams.length} ${desk.teams.length === 1 ? 'team' : 'teams'}. Team numbers and team names only: no people, contacts, or photos.`}>
        {desk.teams.length > 0 ? (
          <button type="button" className="btn" onClick={() => void exportCsv()}>
            Export teams (CSV)
          </button>
        ) : null}
      </PageHeader>
      <AdminGate what="change the team list" standalone>
        {listFirst ? <TeamTable /> : null}
        <Card title="Import a team list">
          <TeamImport />
        </Card>
        {listFirst ? null : <TeamTable />}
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

/** Another desk saved the list first: what it changed, and a way to keep both. What was typed stays either way. */
function TeamsChangedDialog({ theirs, clashes, onAdd, onClose }: { theirs: string[]; clashes: string[]; onAdd: () => void; onClose: () => void }) {
  const list = (items: string[]) => (
    <ul>
      {items.map((t) => (
        <li key={t}>{t}</li>
      ))}
    </ul>
  );
  return (
    <Modal
      title="The team list changed"
      onClose={onClose}
      actions={
        <>
          <DialogStopAll />
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            Go back
          </button>
          <button type="button" className="btn primary" onClick={onAdd}>
            Add their changes
          </button>
        </>
      }
    >
      <p>{says('teams.changed')}</p>
      {theirs.length > 0 ? list(theirs) : null}
      {clashes.length > 0 ? (
        <>
          <p>You both changed these. Your list keeps what you have:</p>
          {list(clashes)}
        </>
      ) : null}
      <p className="hint">To drop your own changes instead, go back and press Undo changes.</p>
    </Modal>
  );
}

/** A plain CSV from Excel is windows-1252, so that is read when the bytes are not UTF-8. */
export function csvText(bytes: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/**
 * Paste, drop, or open a CSV. Unknown columns are refused by name, before any row is read.
 * In setup, `next` adds Save and continue: it imports what is in the box first, and stays here if that is refused.
 */
export function TeamImport({ next, nav, children }: { next?: () => void; nav?: ReactNode; children?: ReactNode }) {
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
      void f.arrayBuffer().then((b) => setCsv(csvText(b)), () => toast('OpenArena could not read that file.', 'warn'));
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, [toast]);
  const [replace, setReplace] = useKept(setupKey(desk, 'teamsReplace'), () => false);
  /** The list that Replace was chosen for. */
  const version = useRef(desk.teamsVersion);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [losing, setLosing] = useState<{ says: string; items: string[]; then?: () => void } | null>(null);
  const program = desk.programs.find((p) => p.programId === desk.event?.programId);
  const submit = async (allowLosing = false, then?: () => void) => {
    setBusy(true);
    const r = await post<{ imported: number; says?: string }>('/api/teams/import', { csv, replace, ...(replace ? { version: version.current } : {}), askPits: true, ...(allowLosing ? { allowLosing } : {}) });
    setBusy(false);
    if (!r.ok && r.code === 'confirm') return setLosing({ says: r.says, items: r.problems ?? [], then });
    setLosing(null);
    if (!r.ok && r.code === 'teamsChanged') version.current = r.body!.version as string;
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    setProblems([]);
    setCsv('');
    setReplace(false);
    toast(`Imported ${r.imported} ${r.imported === 1 ? 'team' : 'teams'}.${r.says ? ` ${r.says}` : ''}`);
    await refresh();
    then?.();
  };
  return (
    <>
      {losing ? <LosePitsDialog says={losing.says} items={losing.items} busy={busy} onYes={() => void submit(true, losing.then)} onClose={() => setLosing(null)} /> : null}
      <p className="hint">
        Paste a list, or drop a CSV file on this page. The first line names the columns: {Object.values(TEAM_COLUMN_LABELS).join(', ')}. Only Number is required. {program ? program.teamNumberRule : ''} A team on the list keeps what the file has no column for.
      </p>
      <Problems items={problems.slice(0, 8)} />
      <div className="field-row">
        <label htmlFor="team-csv">Team list, one team on each line</label>
        <textarea id="team-csv" className="textarea mono" rows={6} value={csv} onChange={(e) => setCsv(e.target.value)} />
      </div>
      <div className="actions">
        {bridge?.openCsv ? (
          <button type="button" className="btn" onClick={() => void openCsv()}>
            Open a file
          </button>
        ) : null}
        <label className="checkbox">
          <input type="checkbox" checked={replace} onChange={(e) => {
            version.current = desk.teamsVersion;
            setReplace(e.target.checked);
          }} />
          Replace the whole list. If this is off, new teams are added and teams with the same number are updated.
        </label>
        <span className="spacer" />
        <button type="button" className="btn primary" disabled={busy || !csv.trim()} onClick={() => void submit()}>
          Import
        </button>
      </div>
      {children}
      {next ? (
        <div className="actions" style={{ marginTop: 16 }}>
          {nav}
          <span className="spacer" />
          <button type="button" className="btn primary" disabled={busy} onClick={() => (csv.trim() ? void submit(false, next) : next())}>
            Save and continue
          </button>
        </div>
      ) : null}
    </>
  );
}

function TeamTable() {
  const { desk, refresh, toast } = useDesk();
  const [rows, setRows] = useState<Team[]>(desk.teams);
  /** The rows on the page now, which a save under way may not have. */
  const shown = useRef(rows);
  shown.current = rows;
  const [dirty, setDirty] = useState(false);
  /** The saved list these rows started from. */
  const [base, setBase] = useState({ teams: desk.teams, version: desk.teamsVersion });
  const [changed, setChanged] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const { pits, problem: noPits } = usePits();
  const [losing, setLosing] = useState<{ says: string; items: string[] } | null>(null);
  const pitOf = pitByTeam(pits);
  useEffect(() => {
    if (dirty) return;
    setRows(desk.teams);
    setBase({ teams: desk.teams, version: desk.teamsVersion });
  }, [desk.teams, desk.teamsVersion, dirty]);
  const edit = (i: number, patch: Partial<Team>) => {
    setDirty(true);
    setRows((r) => r.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  };
  const dup = duplicateNumbers(rows);
  // The next row, or Save teams, comes up where the row that went stood.
  const settling = useSettling(rows.length);
  const save = async (allowLosing = false) => {
    setBusy(true);
    // The core checks the list before it asks about pits, so a list it cannot take never asks.
    const r = await post<{ teams?: Team[]; version?: string; says?: string }>('/api/teams/save', { teams: rows, askPits: true, version: base.version, ...(allowLosing ? { allowLosing } : {}) });
    setBusy(false);
    if (!r.ok && r.code === 'confirm') return setLosing({ says: r.says, items: r.problems ?? [] });
    setLosing(null);
    if (!r.ok && r.code === 'teamsChanged') {
      await refresh();
      return setChanged(true);
    }
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    setProblems([]);
    toast(says('setup.saved'));
    // The saved list first, so the next edit starts from it.
    await refresh();
    // Something typed while the save was on its way stays, as a change to the list just saved.
    if (shown.current === rows) setDirty(false);
    else setBase({ teams: r.teams ?? rows, version: r.version });
  };
  const merged = changed ? mergeTeamEdits(base.teams, rows, desk.teams, COLUMN_LABELS) : null;
  const addTheirs = () => {
    if (merged) setRows(merged.rows);
    setBase({ teams: desk.teams, version: desk.teamsVersion });
    setProblems([]);
    setChanged(false);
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
          <button type="button" className="btn small" onClick={addRow}>
            <Icon name="plus" size={14} />
            Add a team
          </button>
        ) : null
      }
    >
      <Problems items={[...problems, ...(dup.length ? [`${dup.length === 1 ? `Team ${dup[0]} appears` : `Teams ${dup.join(', ')} appear`} more than once.`] : [])]} />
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
        <table className="table team-table">
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c} className={`col-${c}`}>{COLUMN_LABELS[c]}</th>
              ))}
              <th className="actions" aria-label="Remove" />
            </tr>
          </thead>
          <tbody>
            {rows.map((t, i) => (
              <tr key={i}>
                {cols.map((c) => (
                  <td key={c} className={`col-${c}`}>
                    {c === 'pitLocation' && !typedPit ? (
                      <span className="mono">{pitOf.get(t.number)?.label ?? (pits ? <span className="muted">None</span> : null)}</span>
                    ) : (
                      <input className={`input${c === 'number' ? ' mono' : ''}`} aria-label={`${COLUMN_LABELS[c]}, row ${i + 1}`} value={t[c]} title={t[c] || undefined} maxLength={c === 'notes' ? 200 : 80} onChange={(e) => edit(i, { [c]: e.target.value } as Partial<Team>)} />
                    )}
                  </td>
                ))}
                <td className="actions">
                  <button type="button" className="btn ghost icon small" aria-label={`Remove team ${t.number}`} title="Remove" onClick={(e) => {
                    if (settling(e)) return;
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
        <LosePitsDialog says={losing.says} items={losing.items} busy={busy} onYes={() => void save(true)} onClose={() => setLosing(null)} />
      ) : null}
      {merged ? <TeamsChangedDialog theirs={merged.theirs} clashes={merged.clashes} onAdd={addTheirs} onClose={() => setChanged(false)} /> : null}
      {dirty ? (
        <Settle on={rows.length}>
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
        </Settle>
      ) : null}
    </Card>
  );
}
