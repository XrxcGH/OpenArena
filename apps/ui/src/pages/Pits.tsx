import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { compareTeamNumbers, pitRowLetters, pitRowNumber } from '@openarena/domain';
import { post as save, useDesk } from '../desk.js';
import { areasOf, draftOf, draftPits, firstDraft, pitByTeam, usePits, withCellsOf, type AreaDraft, type PitAreaView, type PitCellView, type PitsView } from '../lib/pits.js';
import { pitsPrintUrl, printPage } from '../lib/printTab.js';
import { AdminGate, PageHeader, useAdmin } from '../shell/AdminGate.js';
import { DialogStopAll } from '../shell/FieldKeys.js';
import { Icon } from '../shell/icons.js';
import { Modal, Problems } from '../shell/Modal.js';
import { Callout, Card, EmptyState, Segmented, Switch } from '../shell/pageKit.js';
import { Settle } from '../shell/Settle.js';
import { get, post } from './allinone/client.js';
import type { PageProps } from './index.js';
import './Pits.css';

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

type Action = 'layout' | 'shuffle' | 'place' | 'swap' | 'remove' | 'lock';
/** Sends a change. `stay` keeps the dialog open after it. */
type Send = (action: Action, body: Record<string, unknown>, stay?: boolean) => Promise<boolean>;

type Dialog =
  | { kind: 'cell'; areaId: string; row: number; column: number }
  | { kind: 'team'; team: string }
  | { kind: 'shuffle' }
  | { kind: 'losing'; body: Record<string, unknown>; says: string; problems: string[] };

/** A layout typed but not saved, kept while the window is open: another page takes this one off the screen. */
let typed: { event: string; draft: AreaDraft[]; from: AreaDraft[] } | null = null;

/** The pit map: rows and columns, a random draw, and changes by hand. */
export function PitsPage(_props: PageProps) {
  const { desk, go, toast, matchRunning } = useDesk();
  const { shown } = useAdmin();
  const { pits, problem, setPits } = usePits();
  const event = desk.event?.eventKey ?? '';
  const [draft, setDraftState] = useState<AreaDraft[] | null>(() => (typed?.event === event ? typed.draft : null));
  const setDraft = (next: AreaDraft[] | null) => {
    // The areas the typing began with. The core refuses the layout when another desk saved one since.
    typed = next && { event, draft: next, from: typed?.event === event ? typed.from : (pits?.areas ?? []).map(draftOf) };
    setDraftState(next);
  };
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<{ at: 'layout' | 'map'; items: string[] } | null>(null);
  const savePdf = typeof window === 'undefined' ? undefined : window.openarena?.desktop?.savePdf;
  const names = new Map(desk.teams.map((t) => [t.number, t.shortName || t.displayName]));
  const nameOf = (team: string) => names.get(team) ?? '';

  const openDialog = (next: Dialog | null) => {
    setRefused(null);
    setDialog(next);
  };
  /** The areas now, as the core compares them. */
  const areasNow = () => (pits ? areasOf(pits.areas.map(draftOf)) : []);
  const send: Send = async (action, body, stay = false) => {
    setBusy(true);
    const r = await post(`/api/pits/${action}`, action === 'layout' && !('from' in body) ? { ...body, from: areasNow() } : body);
    setBusy(false);
    if (r.code === 'pitsChanged') {
      const now = await get('/api/pits');
      if (now.ok) {
        setPits(now.pits as PitsView);
        if (typed) typed.from = (now.pits as PitsView).areas.map(draftOf);
      }
    }
    if (r.ok) {
      const next = r.pits as PitsView;
      setPits(next);
      // One pit marked on the map must not undo a layout that is typed but not saved.
      if (action === 'layout') setDraft(draft && dialog?.kind === 'cell' ? draft : null);
      toast(r.says ?? 'Saved.');
      setRefused(null);
      if (!stay) setDialog(null);
      return true;
    }
    if (r.code === 'confirm') openDialog({ kind: 'losing', body, says: r.says ?? '', problems: r.problems ?? [] });
    else setRefused({ at: action === 'layout' ? 'layout' : 'map', items: r.problems?.length ? r.problems : [r.says ?? 'That did not work.'] });
    return false;
  };

  const changeDraft = (next: AreaDraft[] | null) => {
    setDraft(next);
    if (next === null) setRefused(null);
  };

  const hasLayout = pits !== null && pits.areas.length > 0;
  // Closed pits are marked on the map, not typed. Another window may have marked one since.
  const drafts = (draft && pits ? withCellsOf(draft, pits) : draft) ?? (hasLayout ? pits.areas.map(draftOf) : [firstDraft(pits?.counts.teams ?? 0)]);
  const problems = (at: 'layout' | 'map') => <Problems items={dialog === null && refused?.at === at ? refused.items.slice(0, 8) : []} />;

  return (
    <div className="pits">
      <PageHeader title="Pits" sub="Type the rows and columns, place every team at random, and put a team in a pit by hand.">
        {!hasLayout ? null : savePdf ? (
          // A print window blocks the page, and Stop All with it, as on Join codes.
          <button type="button" className="btn" onClick={() => void savePdf('pit-map.pdf')}>
            Save a PDF to print
          </button>
        ) : printPage() !== 'pits' ? (
          <button type="button" className="btn" title="Opens the pit map in another tab to print, so Stop All keeps working here." onClick={() => window.open(pitsPrintUrl(), '_blank', 'noopener')}>
            Open a tab to print
          </button>
        ) : (
          <button type="button" className="btn" disabled={matchRunning} title={matchRunning ? 'Print after this match ends.' : undefined} onClick={() => window.print()}>
            Print
          </button>
        )}
      </PageHeader>
      {problem ? (
        <Callout kind="warn" role="status">
          {problem}
        </Callout>
      ) : null}
      <AdminGate what="change the pits" standalone>
        {pits && hasLayout ? (
          <Card title="Pit map">
            {problems('map')}
            <MapControls pits={pits} busy={busy} nameOf={nameOf} onOpen={openDialog} send={send} />
            <PitMaps pits={pits} nameOf={nameOf} onPick={(areaId, c) => openDialog({ kind: 'cell', areaId, row: c.row, column: c.column })} />
            <p className="hint">Press a pit to put a team in it, move, swap, or lock its team, or mark it as not for a team. With a keyboard, the arrow keys move between pits and Enter opens one.</p>
          </Card>
        ) : null}
        {pits && desk.teams.length === 0 ? (
          <EmptyState
            icon="teams"
            title="No teams yet"
            actions={
              <button type="button" className="btn" onClick={() => go('teams')}>
                Go to Teams
              </button>
            }
          >
            Make the layout now if you like. Add the teams before you place them.
          </EmptyState>
        ) : null}
        {pits ? (
          <Card title="Layout">
            {problems('layout')}
            <LayoutForm drafts={drafts} teams={pits.counts.teams} dirty={draft !== null} made={hasLayout} busy={busy} onChange={changeDraft} onSave={() => void send('layout', { areas: areasOf(drafts), ...(typed && pits ? { from: areasOf(withCellsOf(typed.from, pits)) } : {}) })} />
          </Card>
        ) : null}
        {pits ? (
          <Card title="Pit list">
            <PitListSwitch />
          </Card>
        ) : null}
      </AdminGate>
      {pits && hasLayout && !shown ? (
        <Card title="Pit map">
          <PitMaps pits={pits} nameOf={nameOf} />
        </Card>
      ) : null}
      {pits && dialog ? <PitDialog key={dialog.kind} dialog={dialog} pits={pits} nameOf={nameOf} busy={busy} problems={refused?.items ?? []} send={send} onClose={() => openDialog(null)} /> : null}
      {pits && hasLayout ? <PrintSheet pits={pits} nameOf={nameOf} title={desk.event?.name ?? ''} /> : null}
    </div>
  );
}

/** The counts, the random draws, and the teams that still need a pit. */
export function MapControls({ pits, busy, nameOf, onOpen, send }: { pits: PitsView; busy: boolean; nameOf: (team: string) => string; onOpen: (d: Dialog) => void; send: Send }) {
  const { counts, unplaced, withdrawn } = pits;
  const loose = [...pitByTeam(pits).values()].some((c) => !c.locked);
  return (
    <>
      <p>
        {count(counts.teams, 'team')}, {count(counts.pits, 'pit')}, {counts.free} free.
      </p>
      {counts.missing > 0 ? <Callout kind="warn">{`${count(counts.missing, 'pit is', 'pits are')} missing. Add rows or columns under Layout.`}</Callout> : null}
      <div className="actions">
        <button type="button" className="btn primary" disabled={busy || counts.teams === 0} onClick={() => (loose ? onOpen({ kind: 'shuffle' }) : void send('shuffle', {}))}>
          Place every team at random
        </button>
        {unplaced.length > 0 && counts.taken > 0 ? (
          <button type="button" className="btn" disabled={busy} onClick={() => void send('shuffle', { unplacedOnly: true })}>
            Place only teams with no pit
          </button>
        ) : null}
        <button type="button" className="btn" disabled={busy || counts.teams + withdrawn.length === 0} onClick={() => onOpen({ kind: 'team', team: '' })}>
          Put a team in a pit
        </button>
      </div>
      {unplaced.length + withdrawn.length > 0 ? (
        <div className="pits-waiting">
          <span className="label">No pit yet</span>
          {[...unplaced, ...withdrawn].map((t) => (
            <button key={t} type="button" className="btn small mono" title={nameOf(t)} aria-label={`Put team ${t} in a pit`} onClick={() => onOpen({ kind: 'team', team: t })}>
              {t}
              {withdrawn.includes(t) ? ' (withdrawn)' : ''}
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}

/** What a cell is, in words: for screen readers and for the title of its dialog. */
function cellText(c: PitCellView): string {
  const where = c.label ? `Pit ${c.label}` : `Row ${c.row}, column ${c.column}`;
  if (c.use === 'blocked') return `${where}, not usable${c.keptFor ? `, ${c.keptFor}` : ''}`;
  if (c.use === 'reserved') return `${where}, kept for ${c.keptFor}`;
  return c.team ? `${where}, team ${c.team}${c.locked ? ', locked' : ''}` : `${where}, free`;
}

function CellFace({ cell: c, name }: { cell: PitCellView; name: string }) {
  return (
    <>
      <span className="pit-label mono">{c.label}</span>
      {c.use !== 'pit' ? <span className="pit-note" dir="auto">{c.keptFor || 'Not usable'}</span> : c.team ? <span className="pit-team mono">{c.team}</span> : <span className="pit-note">Free</span>}
      {c.team && name ? <span className="pit-name" dir="auto">{name}</span> : null}
    </>
  );
}

const cellClass = (c: PitCellView) => `pit-cell${c.use !== 'pit' ? ' closed' : c.team ? ' taken' : ''}${c.locked ? ' locked' : ''}`;
const rowsOf = (a: PitAreaView) => Array.from({ length: a.rows }, (_x, i) => a.cells.slice(i * a.columns, (i + 1) * a.columns));

/** Every area as a grid of pits. With `onPick`, each one is a button and the arrow keys move between them. */
export function PitMaps({ pits, nameOf, onPick }: { pits: PitsView; nameOf: (team: string) => string; onPick?: (areaId: string, c: PitCellView) => void }) {
  return (
    <>
      {pits.areas.map((a) => (
        <PitGrid key={a.areaId} area={a} titled={pits.areas.length > 1} nameOf={nameOf} {...(onPick ? { onPick: (c: PitCellView) => onPick(a.areaId, c) } : {})} />
      ))}
    </>
  );
}

function PitGrid({ area: a, titled, nameOf, onPick }: { area: PitAreaView; titled: boolean; nameOf: (team: string) => string; onPick?: (c: PitCellView) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  // A smaller layout may no longer have the cell that had the focus.
  const active = at < a.cells.length ? at : 0;
  const onKey = (e: KeyboardEvent, i: number) => {
    const column = i % a.columns;
    const to = { ArrowLeft: column > 0 ? i - 1 : i, ArrowRight: column < a.columns - 1 ? i + 1 : i, ArrowUp: i - a.columns, ArrowDown: i + a.columns, Home: i - column, End: i - column + a.columns - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    ref.current?.querySelectorAll<HTMLElement>('.pit-cell')[to]?.focus();
  };
  return (
    <div className="pits-area">
      {titled ? <h3>{a.name}</h3> : null}
      <div className="pits-scroll">
        <div ref={ref} className="pits-grid" role="grid" aria-label={a.name} style={{ gridTemplateColumns: `repeat(${a.columns}, minmax(88px, 1fr))` }}>
          {rowsOf(a).map((row, r) => (
            <div key={r} role="row" className="pits-row">
              {row.map((c, k) => {
                const i = r * a.columns + k;
                const name = c.team ? nameOf(c.team) : '';
                const face = (
                  <>
                    <CellFace cell={c} name={name} />
                    {c.locked ? (
                      <span className="pit-lock">
                        <Icon name="lock" size={14} />
                      </span>
                    ) : null}
                  </>
                );
                return (
                  <div key={k} role="gridcell">
                    {onPick ? (
                      <button type="button" className={cellClass(c)} aria-label={cellText(c)} title={name || undefined} tabIndex={i === active ? 0 : -1} onFocus={() => setAt(i)} onKeyDown={(e) => onKey(e, i)} onClick={() => onPick(c)}>
                        {face}
                      </button>
                    ) : (
                      <div className={cellClass(c)}>{face}</div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** The map on paper: every area on one page, in black on white. Locks and reasons stay at the desk. */
export function PrintSheet({ pits, nameOf, title }: { pits: PitsView; nameOf: (team: string) => string; title: string }) {
  return (
    <div className="pits-sheet" aria-hidden="true">
      {/* Only while this page is open, so Join codes keep their own paper. */}
      {pits.areas.some((a) => a.columns > a.rows) ? <style>{'@page { size: landscape; }'}</style> : null}
      <h2>{title ? `${title}: pit map` : 'Pit map'}</h2>
      {pits.areas.map((a) => (
        <div key={a.areaId} className="pits-sheet-area" style={{ flexGrow: a.rows }}>
          {pits.areas.length > 1 ? <h3>{a.name}</h3> : null}
          <div className="pits-sheet-grid" style={{ gridTemplateColumns: `repeat(${a.columns}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${a.rows}, minmax(0, 1fr))` }}>
            {a.cells.map((c) => (
              <div key={`${c.row} ${c.column}`} className={cellClass(c)}>
                <CellFace cell={c} name={c.team ? nameOf(c.team) : ''} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function LayoutForm({ drafts, teams, dirty, made, busy, onChange, onSave }: { drafts: AreaDraft[]; teams: number; dirty: boolean; made: boolean; busy: boolean; onChange: (d: AreaDraft[] | null) => void; onSave: () => void }) {
  const edit = (i: number, patch: Partial<AreaDraft>) => onChange(drafts.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  const pits = draftPits(drafts);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
    >
      {drafts.map((d, i) => {
        const letters = d.labels.style === 'letters';
        const field = (id: string, label: string, input: ReactNode) => (
          <div className="field-row">
            <label htmlFor={`pit-${id}-${i}`}>{label}</label>
            {input}
          </div>
        );
        return (
          <div key={i} className="pits-form" role="group" aria-label={d.name || `Area ${i + 1}`}>
            {field('name', 'Area name', <input id={`pit-name-${i}`} className="input" maxLength={40} value={d.name} onChange={(e) => edit(i, { name: e.target.value })} />)}
            {field('rows', 'Rows', <input id={`pit-rows-${i}`} className="input mono pits-number" type="number" min={1} max={50} value={d.rows} onChange={(e) => edit(i, { rows: e.target.value })} />)}
            {field('columns', 'Columns', <input id={`pit-columns-${i}`} className="input mono pits-number" type="number" min={1} max={50} value={d.columns} onChange={(e) => edit(i, { columns: e.target.value })} />)}
            <div className="field-row">
              <span className="label">Pit labels</span>
              <Segmented
                label={`Pit labels, ${d.name || `area ${i + 1}`}`}
                value={d.labels.style}
                options={[
                  { value: 'letters', label: 'A1, A2' },
                  { value: 'numbers', label: '1, 2, 3' },
                ]}
                onChange={(style) => style !== d.labels.style && edit(i, { labels: { ...d.labels, style, startRow: 'A', startNumber: 1 }, start: style === 'letters' ? 'A' : '1' })}
              />
            </div>
            {field('start', letters ? 'First row letter' : 'First number', <input id={`pit-start-${i}`} className="input mono pits-number" maxLength={letters ? 2 : 4} inputMode={letters ? undefined : 'numeric'} value={d.start} onChange={(e) => edit(i, { start: letters ? e.target.value.toUpperCase() : e.target.value })} />)}
            {made || drafts.length > 1 ? (
              <button type="button" className="btn ghost icon small pits-remove" aria-label={`Remove area ${d.name}`} title="Remove this area" onClick={() => onChange(drafts.filter((_x, j) => j !== i))}>
                <Icon name="x" size={14} />
              </button>
            ) : null}
          </div>
        );
      })}
      <p className="hint">
        {drafts.length === 0 ? 'There are no areas left. Save to remove the pit layout.' : pits === null ? 'Type the rows and columns.' : `${count(pits, 'pit')} for ${count(teams, 'team')}.${pits < teams ? ` That is ${teams - pits} too few.` : ''}`} Add an area for a second room or a second block of pits.
      </p>
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={() => onChange([...drafts, nextArea(drafts)])}>
          Add an area
        </button>
        <span className="spacer" />
        {dirty ? (
          <button type="button" className="btn" disabled={busy} onClick={() => onChange(null)}>
            Undo changes
          </button>
        ) : null}
        <button type="submit" className={`btn${made ? '' : ' primary'}`} disabled={busy || (made && !dirty)}>
          Save layout
        </button>
      </div>
    </form>
  );
}

/** A new area starts at the letter after the last one, so no two pits share a label. */
export function nextArea(drafts: readonly AreaDraft[]): AreaDraft {
  const ends = drafts.filter((d) => d.labels.style === 'letters' && /^[A-Z]{1,2}$/.test(d.start)).map((d) => pitRowNumber(d.start) + (Number(d.rows) || 1));
  const start = pitRowLetters(Math.min(pitRowNumber('ZZ'), Math.max(1, ...ends)));
  const names = new Set(drafts.map((d) => d.name.trim().toLowerCase()));
  let n = drafts.length + 1;
  while (names.has(`area ${n}`)) n += 1;
  return { ...firstDraft(0), name: `Area ${n}`, rows: '2', columns: '6', start };
}

/** The host's switch for the public pit list. Off until the host turns it on. */
function PitListSwitch() {
  const { desk, refresh, toast } = useDesk();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const set = async (next: boolean) => {
    setBusy(true);
    const r = await save('/api/event/settings', { settings: { pitList: next } });
    setBusy(false);
    if (!r.ok) return setProblem(r.says);
    setProblem(null);
    toast(next ? 'The pit list is on.' : 'The pit list is off.');
    await refresh();
  };
  return (
    <>
      {/* The other desk may turn it just before a press here. */}
      <Settle on={desk.event?.pitList === true}>
        <Switch checked={desk.event?.pitList === true} label="Show the pit list on the pit display" disabled={busy} onChange={(v) => void set(v)} />
      </Settle>
      <p className="hint">While it is on, the pit display takes turns between the rankings and each team's pit, and any device on the event network can read the list. Locks and reasons stay at the desk.</p>
      {problem ? <Problems items={[problem]} /> : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------

interface DialogProps {
  pits: PitsView;
  nameOf: (team: string) => string;
  busy: boolean;
  problems: string[];
  send: Send;
  onClose: () => void;
}

export function PitDialog({ dialog, ...p }: DialogProps & { dialog: Dialog }) {
  if (dialog.kind === 'team') return <PlaceDialog {...p} team={dialog.team} pit="" />;
  if (dialog.kind === 'shuffle') return <ShuffleDialog {...p} />;
  if (dialog.kind === 'losing')
    return (
      <PitsModal
        {...p}
        title={p.pits.areas.length > 0 ? 'Change the layout?' : 'Save the layout?'}
        cancel={p.pits.areas.length > 0 ? 'Keep the layout' : 'Go back'}
        action={
          <button type="button" className="btn warn" disabled={p.busy} onClick={() => void p.send('layout', { ...dialog.body, allowLosing: true })}>
            {p.pits.areas.length > 0 ? 'Change it anyway' : 'Save it anyway'}
          </button>
        }
      >
        <p>{dialog.says}</p>
        <ul>
          {dialog.problems.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      </PitsModal>
    );
  const cell = p.pits.areas.find((a) => a.areaId === dialog.areaId)?.cells.find((c) => c.row === dialog.row && c.column === dialog.column);
  if (!cell) return null;
  if (cell.team) return <TeamDialog {...p} cell={cell} team={cell.team} />;
  return cell.use === 'pit' ? <PlaceDialog {...p} team="" pit={cell.label} areaId={dialog.areaId} cell={cell} /> : <ClosedDialog {...p} areaId={dialog.areaId} cell={cell} />;
}

function PitsModal({ title, cancel = 'Cancel', action, busy, problems, onClose, children }: Pick<DialogProps, 'busy' | 'problems' | 'onClose'> & { title: string; cancel?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Modal
      title={title}
      onClose={onClose}
      busy={busy}
      actions={
        <>
          <DialogStopAll />
          <span className="spacer" />
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            {cancel}
          </button>
          {action}
        </>
      }
    >
      <Problems items={problems.slice(0, 8)} />
      {children}
    </Modal>
  );
}

function ShuffleDialog(p: DialogProps) {
  const placed = [...pitByTeam(p.pits).values()];
  const locked = placed.filter((c) => c.locked).length;
  return (
    <PitsModal
      {...p}
      title="Place every team again?"
      action={
        <button type="button" className="btn primary" disabled={p.busy} onClick={() => void p.send('shuffle', {})}>
          Place every team at random
        </button>
      }
    >
      <p>
        {count(placed.length - locked, 'team')} with a pit may move to another one. {locked > 0 ? `${count(locked, 'locked team stays', 'locked teams stay')} in place.` : 'Lock a team first to keep it in its pit.'}
      </p>
    </PitsModal>
  );
}

function ReasonSelect({ pits, value, disabled, onChange }: { pits: PitsView; value: string; disabled: boolean; onChange: (v: string) => void }) {
  return (
    <div className="field-row">
      <label htmlFor="pit-reason">Reason (private)</label>
      <select id="pit-reason" className="select" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        <option value="">No reason</option>
        {Object.entries(pits.reasons).map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Puts a team in a pit. The team or the pit may be set already; with no pit, a free one is drawn. */
function PlaceDialog({ team: startTeam, pit: startPit, areaId, cell, ...p }: DialogProps & { team: string; pit: string; areaId?: string; cell?: PitCellView }) {
  const [team, setTeam] = useState(startTeam);
  const [pit, setPit] = useState(startPit);
  const [lock, setLock] = useState(true);
  const [reason, setReason] = useState('');
  const placed = pitByTeam(p.pits);
  const waiting = [...p.pits.unplaced, ...p.pits.withdrawn];
  const free = p.pits.areas.flatMap((a) => a.cells.filter((c) => c.use === 'pit' && !c.team).map((c) => ({ label: c.label, area: a.name })));
  const option = (t: string, was = '') => (
    <option key={t} value={t}>
      {`${t} ${p.nameOf(t)}${was}`.trim()}
    </option>
  );
  const put = () => void p.send('place', { team, ...(pit ? { pit } : {}), lock, ...(lock && reason ? { reason } : {}), move: placed.has(team) });
  return (
    <PitsModal
      {...p}
      title={startPit ? `Pit ${startPit} is free` : 'Put a team in a pit'}
      action={
        <button type="button" className="btn primary" disabled={p.busy || !team} onClick={put}>
          Put it here
        </button>
      }
    >
      <div className="field-row">
        <label htmlFor="pit-team">Team</label>
        <select id="pit-team" className="select" value={team} disabled={p.busy} onChange={(e) => setTeam(e.target.value)}>
          <option value="">Choose a team</option>
          {waiting.length > 0 ? <optgroup label="No pit yet">{waiting.map((t) => option(t))}</optgroup> : null}
          {placed.size > 0 ? <optgroup label="Moves from another pit">{[...placed].sort(([a], [b]) => compareTeamNumbers(a, b)).map(([t, c]) => option(t, `, now in ${c.label}`))}</optgroup> : null}
        </select>
      </div>
      {startPit ? null : (
        <div className="field-row">
          <label htmlFor="pit-pit">Pit</label>
          <select id="pit-pit" className="select" value={pit} disabled={p.busy} onChange={(e) => setPit(e.target.value)}>
            <option value="">A random free pit</option>
            {free.map((c) => (
              <option key={c.label} value={c.label}>
                {p.pits.areas.length > 1 ? `${c.label}, ${c.area}` : c.label}
              </option>
            ))}
          </select>
        </div>
      )}
      <label className="checkbox pits-lock">
        <input type="checkbox" checked={lock} disabled={p.busy} onChange={(e) => setLock(e.target.checked)} />
        Lock it, so a random draw leaves it alone
      </label>
      <ReasonSelect pits={p.pits} value={reason} disabled={p.busy || !lock} onChange={setReason} />
      {cell && areaId ? <CloseCell {...p} areaId={areaId} cell={cell} /> : null}
    </PitsModal>
  );
}

/** Sends the whole layout with one cell changed. */
function withCell(pits: PitsView, areaId: string, cell: PitCellView, use: 'pit' | 'blocked' | 'reserved', label = '') {
  return areasOf(
    pits.areas.map((a) => {
      const d = draftOf(a);
      if (a.areaId !== areaId) return d;
      const rest = d.cells.filter((c) => c.row !== cell.row || c.column !== cell.column);
      return { ...d, cells: use === 'pit' ? rest : [...rest, { row: cell.row, column: cell.column, use, label }] };
    }),
  );
}

function CloseCell({ pits, areaId, cell, busy, send }: DialogProps & { areaId: string; cell: PitCellView }) {
  const [keptFor, setKeptFor] = useState('');
  return (
    <div className="pits-close">
      <div className="field-row">
        <label htmlFor="pit-kept">Not for a team? Say what it is kept for</label>
        <div className="row">
          <input id="pit-kept" className="input" maxLength={20} placeholder="Such as Inspection" value={keptFor} disabled={busy} onChange={(e) => setKeptFor(e.target.value)} />
          <button type="button" className="btn" disabled={busy} onClick={() => void send('layout', { areas: withCell(pits, areaId, cell, keptFor.trim() ? 'reserved' : 'blocked', keptFor.trim()) })}>
            {keptFor.trim() ? 'Keep it' : 'Mark as not usable'}
          </button>
        </div>
      </div>
    </div>
  );
}

function ClosedDialog({ areaId, cell, ...p }: DialogProps & { areaId: string; cell: PitCellView }) {
  return (
    <PitsModal
      {...p}
      title={cellText(cell)}
      action={
        <button type="button" className="btn primary" disabled={p.busy} onClick={() => void p.send('layout', { areas: withCell(p.pits, areaId, cell, 'pit') })}>
          Open it for a team
        </button>
      }
    >
      <p>No team is placed here.</p>
    </PitsModal>
  );
}

/** A pit with a team: lock it, move or swap it, or take the team out. */
function TeamDialog({ cell, team, ...p }: DialogProps & { cell: PitCellView; team: string }) {
  const [to, setTo] = useState('');
  const spots = p.pits.areas.flatMap((a) => a.cells.filter((c) => c.use === 'pit' && c.team !== team));
  const target = spots.find((c) => c.label === to);
  const move = () => void (target?.team ? p.send('swap', { teams: [team, target.team] }) : p.send('place', { team, pit: to, move: true }));
  return (
    <PitsModal
      {...p}
      title={`Pit ${cell.label}: team ${team}`}
      cancel="Close"
      action={
        <button type="button" className="btn danger" disabled={p.busy} onClick={() => void p.send('remove', { team })}>
          Take the team out
        </button>
      }
    >
      {p.nameOf(team) ? <p>{p.nameOf(team)}</p> : null}
      <div className="field-row">
        <Switch checked={cell.locked} label="Lock to this pit, so a random draw leaves it alone" disabled={p.busy} onChange={(v) => void p.send('lock', { team, locked: v }, true)} />
      </div>
      <ReasonSelect pits={p.pits} value={cell.reason ?? ''} disabled={p.busy || !cell.locked} onChange={(v) => void p.send('lock', { team, locked: true, reason: v || null }, true)} />
      <div className="field-row">
        <label htmlFor="pit-to">Move it or swap it</label>
        <div className="row">
          <select id="pit-to" className="select" value={to} disabled={p.busy} onChange={(e) => setTo(e.target.value)}>
            <option value="">Choose a pit</option>
            <optgroup label="Free pits">
              {spots
                .filter((c) => !c.team)
                .map((c) => (
                  <option key={c.label} value={c.label}>
                    {c.label}
                  </option>
                ))}
            </optgroup>
            <optgroup label="Swap with a team">
              {spots
                .filter((c) => c.team)
                .map((c) => (
                  <option key={c.label} value={c.label}>
                    {`${c.label}, ${c.team} ${p.nameOf(c.team!)}`.trim()}
                  </option>
                ))}
            </optgroup>
          </select>
          <button type="button" className="btn primary" disabled={p.busy || !target} onClick={move}>
            {target?.team ? 'Swap the two teams' : 'Move it there'}
          </button>
        </div>
        <span className="hint">A team moved by hand is locked. A swap locks both teams.</span>
      </div>
    </PitsModal>
  );
}
