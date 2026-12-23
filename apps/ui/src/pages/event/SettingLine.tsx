import { GOAL_OFF, type RuleValue, type SettingRow } from '@openarena/domain';
import { Icon } from '../../shell/icons.js';

export interface LineActions {
  set: (row: SettingRow, value: RuleValue | null) => void;
  type: (row: SettingRow) => void;
  fix?: (row: SettingRow) => void;
}

/** Minus, the number, and plus. The number opens the keypad. */
export function Stepper({ row, off, on }: { row: SettingRow; off: boolean; on: Pick<LineActions, 'set' | 'type'> }) {
  const n = typeof row.value === 'number' ? row.value : null;
  const step = row.step ?? 1;
  return (
    <div className="evs-step">
      <button type="button" aria-label={`Lower ${row.label}`} disabled={off || n === null || n - step < row.min!} onClick={() => on.set(row, n! - step)}>
        <Icon name="minus" />
      </button>
      <button type="button" className={`evs-value${n === null ? ' words' : ''}`} aria-label={`Type ${row.label}, now ${row.words}`} disabled={off} onClick={() => on.type(row)}>
        {n === null && row.value !== GOAL_OFF ? 'TYPE IT' : row.words}
        {off ? null : <Icon name="pencil" />}
      </button>
      <button type="button" aria-label={`Raise ${row.label}`} disabled={off || n === null || n + step > row.max!} onClick={() => on.set(row, n! + step)}>
        <Icon name="plus" />
      </button>
    </div>
  );
}

export function Choices({ row, off, on }: { row: SettingRow; off: boolean; on: Pick<LineActions, 'set'> }) {
  return (
    <div className="evs-choices" role="group" aria-label={row.label}>
      {row.choices!.map((c) => (
        <button key={c.value} type="button" aria-pressed={row.value === c.value} disabled={off} onClick={() => row.value !== c.value && on.set(row, c.value)}>
          {c.label}
        </button>
      ))}
    </div>
  );
}

/** One setting: its name, its control, and the official value beside it. A changed one says so. */
export function SettingLine({ row, on }: { row: SettingRow; on: LineActions }) {
  const off = !row.lockState.open;
  return (
    <div className={`evs-row${row.changed ? ' changed' : ''}${off ? ' locked' : ''}`}>
      <div className="evs-name">
        <b>
          {row.label}
          {row.changed ? <em>CHANGED</em> : null}
        </b>
        {row.help ? <small>{row.help}</small> : null}
      </div>
      {row.kind === 'choice' ? <Choices row={row} off={off} on={on} /> : <Stepper row={row} off={off} on={on} />}
      {off && row.lockState.fix && on.fix ? (
        <button type="button" className="evs-fix" onClick={() => on.fix!(row)}>
          FIX
        </button>
      ) : (
        <span className="evs-lock">{off ? <Icon name="lock" /> : null}</span>
      )}
      <span className="evs-official">
        <small>OFFICIAL</small>
        <b>{row.official}</b>
      </span>
    </div>
  );
}

/** One ranking bonus: the number it takes, raised, lowered, or taken away. */
export function GoalLine({ row, on }: { row: SettingRow; on: LineActions }) {
  const off = !row.lockState.open;
  const gone = row.value === GOAL_OFF;
  return (
    <div className={`evs-row goal${row.changed || (gone && row.start === null) ? ' changed' : ''}${off ? ' locked' : ''}`}>
      <div className="evs-name">
        <b>
          {gone ? <s>{row.label}</s> : row.label}
          {row.changed ? <em>CHANGED</em> : null}
        </b>
        <small>{row.help}</small>
      </div>
      {gone ? <span className="evs-gone">NOT USED</span> : <Stepper row={row} off={off} on={on} />}
      <span className="evs-official">
        <small>{row.officialValue === null ? '' : 'OFFICIAL'}</small>
        <b>{row.official}</b>
      </span>
      {off ? (
        row.lockState.fix && on.fix ? (
          <button type="button" className="evs-fix" onClick={() => on.fix!(row)}>
            FIX
          </button>
        ) : (
          <span className="evs-lock">
            <Icon name="lock" />
          </span>
        )
      ) : gone ? (
        <button type="button" className="evs-back" onClick={() => on.set(row, row.start)}>
          PUT BACK
        </button>
      ) : (
        <button type="button" className="evs-remove" onClick={() => on.set(row, GOAL_OFF)}>
          <Icon name="x" />
          REMOVE
        </button>
      )}
    </div>
  );
}
