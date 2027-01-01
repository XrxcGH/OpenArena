import { useState, type ReactNode } from 'react';
import { isFunMatch, type OpenArenaState, type RuleValue, type SettingArea, type SettingRow, type StoredEvent } from '@openarena/domain';
import { Icon } from '../../shell/icons.js';
import { Modal } from '../../shell/Modal.js';
import { Settle } from '../../shell/Settle.js';
import { FixMistake } from './FixMistake.js';
import { NumberPad } from './NumberPad.js';
import { resetList, type Draft, type Rules } from './rules.js';
import { Choices, GoalLine, SettingLine } from './SettingLine.js';

export type PageId = SettingArea | 'details' | 'system';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 'S'}`;
const find = (rows: readonly SettingRow[], key: string) => rows.find((r) => r.key === key);
const words = (rows: readonly SettingRow[], key: string) => find(rows, key)?.words ?? '';

interface Tile {
  id: PageId;
  icon: string;
  title: string;
  lines: [string, string];
}

/** How many matches the published qualification schedule has for each team, surrogate matches left out; null before it is published. */
export function publishedEach(state: Pick<OpenArenaState, 'schedule' | 'matches'>): number | null {
  if (!state.schedule.publishedLevels.includes('qualification')) return null;
  const count = new Map<string, number>();
  for (const { match } of Object.values(state.matches.byKey)) {
    if (match.level !== 'qualification' || isFunMatch(match)) continue;
    for (const side of match.sides) for (const t of side.teams) if (!side.surrogates?.includes(t)) count.set(t, (count.get(t) ?? 0) + 1);
  }
  return count.size > 0 ? Math.max(...count.values()) : null;
}

/** What each tile says before it is opened: the values people look for most. */
export function tilesOf(rows: readonly SettingRow[], event: StoredEvent, system: string, each: number | null = null): Tile[] {
  const goals = rows.filter((r) => r.kind === 'goal');
  const used = goals.filter((g) => typeof g.value === 'number').length;
  const tier = find(rows, 'event.tier');
  const breaks = breakRows(rows, event);
  const tiles: Tile[] = [
    { id: 'details', icon: 'event', title: 'EVENT DETAILS', lines: [event.name, event.startDate === event.endDate ? event.startDate : `${event.startDate} to ${event.endDate}`] },
    { id: 'times', icon: 'matches', title: 'MATCH TIMES', lines: [`AUTO ${words(rows, 'match.autoSec')}`, `TELEOP ${words(rows, 'match.teleopSec')}`] },
    { id: 'scoring', icon: 'results', title: 'SCORING', lines: [goals.length > 0 ? `${used} of ${goals.length} ranking bonuses` : 'Points and fouls', tier?.words ?? ''] },
    { id: 'alliances', icon: 'teams', title: 'ALLIANCES', lines: [`${words(rows, 'selection.teamsPerAlliance')} teams in each`, words(rows, 'selection.allianceCount') === 'BY TEAMS' ? 'Count by teams' : `${words(rows, 'selection.allianceCount')} alliances`] },
    { id: 'schedule', icon: 'schedule', title: 'SCHEDULE', lines: [`${each ?? words(rows, 'schedule.matchesPerTeam')} ${String(each ?? words(rows, 'schedule.matchesPerTeam')) === '1' ? 'match' : 'matches'} for each team`, `${words(rows, 'schedule.restMin')} rest`] },
    { id: 'playoffs', icon: 'clipboard', title: 'PLAYOFFS', lines: [`${words(rows, 'playoffs.restMin')} rest`, plural(breaks.filter((b) => b.value !== 0).length, 'BREAK').toLowerCase()] },
    { id: 'screens', icon: 'displays', title: 'SCREENS', lines: [`${words(rows, 'screens.theme')} colors`, `Pit list ${words(rows, 'screens.pitList').toLowerCase()}`] },
    { id: 'system', icon: 'sources', title: 'FIELD SYSTEM', lines: [system, 'Who runs the matches'] },
  ];
  return tiles.filter((t) => t.id === 'details' || t.id === 'system' || rows.some((r) => r.area === t.id));
}

/** The breaks of the bracket this event plays, or of the largest one while it is not known. */
export function breakRows(rows: readonly SettingRow[], event: Pick<StoredEvent, 'allianceCount'>, alliances?: number): SettingRow[] {
  const all = rows.filter((r) => r.break);
  const counts = [...new Set(all.map((r) => r.break!.alliances))];
  const want = alliances ?? (event.allianceCount && counts.includes(event.allianceCount) ? event.allianceCount : Math.max(...counts));
  return all.filter((r) => r.break!.alliances === want);
}

export function Hub({ rows, event, system, each, open, unsaved, footer }: { each?: number | null; rows: readonly SettingRow[]; event: StoredEvent; system: string; open: (id: PageId) => void; unsaved: boolean; footer: ReactNode }) {
  return (
    <>
      <div className="evs-hub">
        {tilesOf(rows, event, system, each).map((t) => {
          const inside = rows.filter((r) => r.area === t.id);
          const changed = inside.filter((r) => r.changed).length;
          const locked = inside.length > 0 && inside.every((r) => !r.lockState.open);
          const missing = inside.filter((r) => r.value === null).length;
          return (
            <button key={t.id} type="button" className={changed > 0 ? 'changed' : ''} onClick={() => open(t.id)}>
              <Icon name={t.icon} size={30} />
              <b>{t.title}</b>
              <span>{t.lines[0]}</span>
              <span>{t.lines[1]}</span>
              <span className="chips">
                {t.id === 'details' && unsaved ? <em className="warn">NOT SAVED</em> : null}
                {changed > 0 ? <em>{changed} CHANGED</em> : null}
                {missing > 0 ? <em className="warn">{missing} MISSING</em> : null}
                {locked ? (
                  <em className="lock">
                    <Icon name="lock" size={14} /> LOCKED
                  </em>
                ) : null}
              </span>
              <i>
                <Icon name="next" size={22} />
              </i>
            </button>
          );
        })}
      </div>
      {footer}
    </>
  );
}

/** Saved or not, what was changed, and the lock, on every page of settings. */
export function Footer({ rules, shown, onReset, resetWords, lockWords }: { rules: Rules; shown: readonly SettingRow[]; onReset: () => void; resetWords: string; lockWords?: string }) {
  if (rules.notSaved) {
    return (
      <footer className="evs-foot bad" role="alert">
        <div>
          <b>NOT SAVED</b>
          <small>{rules.notSaved}</small>
        </div>
        <Settle on={rules.notSaved}>
          <button type="button" onClick={rules.putBack}>
            PUT IT BACK
          </button>
          <button type="button" onClick={rules.anyway ?? rules.tryAgain}>
            {rules.anyway ? 'SAVE ANYWAY' : 'TRY AGAIN'}
          </button>
        </Settle>
      </footer>
    );
  }
  const changed = shown.filter((r) => r.changed).length;
  const missing = shown.filter((r) => r.value === null).length;
  const lock = shown.find((r) => !r.lockState.open) ?? shown[0];
  return (
    <footer className="evs-foot" aria-live="polite">
      <div>
        <b>
          {rules.saving ? 'SAVING' : <><Icon name="check" /> SAVED</>}
          {changed > 0 ? <em>{changed} CHANGED</em> : null}
          {missing > 0 ? <em className="warn">{plural(missing, 'NUMBER')} MISSING. NO POINT IS GIVEN FOR {missing === 1 ? 'IT' : 'THEM'}</em> : null}
        </b>
        {lock ? <small>{lockWords ?? lock.lockState.says}</small> : null}
      </div>
      {rules.undo ? (
        <button type="button" onClick={rules.undoLast} disabled={rules.saving}>
          <Icon name="undo" /> UNDO: {rules.undo.words}
        </button>
      ) : null}
      {resetList(shown).back.length > 0 ? (
        <button type="button" onClick={onReset} disabled={rules.saving}>
          {resetWords}
        </button>
      ) : null}
    </footer>
  );
}

/** What a reset puts back, before it does. */
export function ResetDialog({ rows, areas, rules, onClose }: { rows: readonly SettingRow[]; areas?: SettingArea[]; rules: Rules; onClose: () => void }) {
  const { back, locked } = resetList(rows, areas);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async () => {
    const why = await rules.apply(Object.fromEntries(back.map((r) => [r.key, r.officialValue])) as Draft);
    if (why) setProblem(why);
    else onClose();
  };
  return (
    <Modal
      title="Back to the official values?"
      onClose={onClose}
      busy={rules.saving}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            KEEP MINE
          </button>
          <button type="button" className="btn primary" disabled={rules.saving} onClick={() => void run()}>
            RESET {back.length}
          </button>
        </>
      }
    >
      <ul className="evs-list">
        {back.map((r) => (
          <li key={r.key}>
            <span>{r.label}</span>
            <i>{r.words}</i>
            <Icon name="next" />
            <b>{r.official}</b>
          </li>
        ))}
        {locked.map((r) => (
          <li key={r.key} className="stay">
            <span>{r.label}</span>
            <i>{r.words}</i>
            <Icon name="lock" />
            <b>STAYS</b>
          </li>
        ))}
      </ul>
      {problem ? <p className="evs-pad-bad" role="alert">{problem}</p> : null}
    </Modal>
  );
}

/** Another event level brings its own bonus numbers, so the changed ones are named first. */
function LevelDialog({ level, goals, rules, onClose }: { level: { value: RuleValue; label: string }; goals: SettingRow[]; rules: Rules; onClose: () => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Modal
      title={`Change to ${level.label}?`}
      onClose={onClose}
      busy={rules.saving}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            CANCEL
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={rules.saving}
            onClick={() =>
              void rules.apply({ 'event.tier': level.value }).then((why) => {
                if (why) setProblem(why);
                else onClose();
              })
            }
          >
            REPLACE MY {plural(goals.length, 'CHANGE')}
          </button>
        </>
      }
    >
      <p>These bonuses get the official number of that level:</p>
      <ul className="evs-list">
        {goals.map((g) => (
          <li key={g.key}>
            <span>{g.label}</span>
            <i>{g.words}</i>
            <Icon name="next" />
            <b>OFFICIAL</b>
          </li>
        ))}
      </ul>
      {problem ? <p className="evs-pad-bad" role="alert">{problem}</p> : null}
    </Modal>
  );
}

/** One area of settings: its tabs, its rows, and the footer. */
export function AreaPage({ area, rules, rows, event }: { area: SettingArea; rules: Rules; rows: readonly SettingRow[]; event: StoredEvent }) {
  const mine = rows.filter((r) => r.area === area);
  const tabs = [...new Set(mine.map((r) => r.tab))];
  const [tab, setTab] = useState(tabs[0]!);
  const [typing, setTyping] = useState<string | null>(null);
  const [fixing, setFixing] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [level, setLevel] = useState<{ value: RuleValue; label: string } | null>(null);
  const [alliances, setAlliances] = useState<number | undefined>(undefined);
  const inTab = mine.filter((r) => r.tab === tab);
  const breaks = inTab.some((r) => r.break);
  const shown = breaks ? breakRows(inTab, event, alliances) : inTab;
  const counts = [...new Set(inTab.flatMap((r) => (r.break ? [r.break.alliances] : [])))].sort((a, b) => a - b);
  const typed = mine.find((r) => r.key === typing);
  const fixed = mine.find((r) => r.key === fixing);
  if (fixed) return <FixMistake row={fixed} rules={rules} onClose={() => setFixing(null)} />;
  // Open, but only with a reason and the code: the fix page asks for both.
  const guarded = (row: SettingRow, go: () => void) => (row.lockState.needsCode ? setFixing(row.key) : go());
  const on = {
    set: (row: SettingRow, value: RuleValue | null) => guarded(row, () => rules.set(row.key, value)),
    type: (row: SettingRow) => guarded(row, () => setTyping(row.key)),
    fix: (row: SettingRow) => setFixing(row.key),
  };
  const tier = shown.find((r) => r.key === 'event.tier');
  const goals = shown.filter((r) => r.kind === 'goal');
  const own = goals.filter((g) => g.value !== g.start);
  return (
    <>
      {tabs.length > 1 ? (
        <nav className="evs-tabs" aria-label="Parts of this page">
          {tabs.map((t) => (
            <button key={t} type="button" aria-current={t === tab ? 'page' : undefined} onClick={() => setTab(t)}>
              {t}
              {mine.some((r) => r.tab === t && r.changed) ? <i aria-label="changed" /> : null}
            </button>
          ))}
        </nav>
      ) : null}
      {tier ? (
        <div className={`evs-level${!tier.lockState.open && tier.lockState.fix ? ' fixable' : ''}`}>
          <b>EVENT LEVEL</b>
          <Choices row={tier} off={!tier.lockState.open} on={{ set: (row, value) => (own.length > 0 ? setLevel(row.choices!.find((c) => c.value === value)!) : on.set(row, value)) }} />
          {!tier.lockState.open && tier.lockState.fix ? (
            <button type="button" className="evs-fix" onClick={() => on.fix(tier)}>
              FIX
            </button>
          ) : null}
        </div>
      ) : null}
      {breaks && counts.length > 1 ? (
        <div className="evs-level">
          <b>BRACKET</b>
          <div className="evs-choices" role="group" aria-label="Bracket">
            {counts.map((c) => (
              <button key={c} type="button" aria-pressed={shown[0]?.break?.alliances === c} onClick={() => setAlliances(c)}>
                {c} ALLIANCES
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <div className="evs-rows">{shown.map((r) => (r === tier ? null : r.kind === 'goal' ? <GoalLine key={r.key} row={r} on={on} /> : <SettingLine key={r.key} row={r} on={on} />))}</div>
      <Footer rules={rules} shown={shown} onReset={() => setResetting(true)} resetWords="RESET THIS PAGE" />
      {typed ? (
        <NumberPad
          row={typed}
          onClose={() => setTyping(null)}
          onDone={(v) => {
            rules.set(typed.key, v);
            setTyping(null);
          }}
        />
      ) : null}
      {resetting ? <ResetDialog rows={shown} rules={rules} onClose={() => setResetting(false)} /> : null}
      {level ? <LevelDialog level={level} goals={own} rules={rules} onClose={() => setLevel(null)} /> : null}
    </>
  );
}
