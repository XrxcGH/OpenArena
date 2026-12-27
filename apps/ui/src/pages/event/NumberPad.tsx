import { useEffect, useRef, useState } from 'react';
import { GOAL_OFF, settingProblem, type RuleValue, type SettingRow } from '@openarena/domain';
import { Icon } from '../../shell/icons.js';
import { Modal } from '../../shell/Modal.js';

/** Digits as they are typed: 60 is 60, and on a clock 130 is 1:30. */
export function typedValue(row: Pick<SettingRow, 'unit'>, digits: string): number | null {
  if (digits === '') return null;
  const n = Number(digits);
  return row.unit === 'clock' ? Math.floor(n / 100) * 60 + (n % 100) : n;
}
const shown = (row: Pick<SettingRow, 'unit'>, digits: string): string => {
  if (row.unit !== 'clock') return digits;
  const d = digits.padStart(3, '0');
  return `${Number(d.slice(0, -2))}:${d.slice(-2)}`;
};

export function NumberPad({ row, onClose, onDone }: { row: SettingRow; onClose: () => void; onDone: (value: RuleValue) => void }) {
  const [digits, setDigits] = useState('');
  const value = typedValue(row, digits);
  const badClock = row.unit === 'clock' && Number(digits.slice(-2)) > 59;
  const problem = value === null ? null : badClock ? 'SECONDS GO FROM 00 TO 59' : settingProblem(row, value);
  const press = (d: string) => setDigits((s) => (s + d).replace(/^0+(?=\d)/, '').slice(0, 4));
  const done = () => value !== null && !problem && onDone(value);
  const now = useRef({ press, done });
  now.current = { press, done };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^\d$/.test(e.key)) now.current.press(e.key);
      else if (e.key === 'Backspace') setDigits((s) => s.slice(0, -1));
      else if (e.key === 'Enter' && !(e.target instanceof HTMLElement && e.target.closest('.modal-actions, .modal-head'))) {
        // A key of the pad has the focus, and Enter would press it.
        e.preventDefault();
        now.current.done();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const official = row.officialValue === GOAL_OFF ? '' : row.official;
  return (
    <Modal
      title={row.label}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            CANCEL
          </button>
          <button type="button" className="btn primary" disabled={value === null || problem !== null} onClick={done}>
            DONE
          </button>
        </>
      }
    >
      <div className="evs-pad">
        <div className="evs-pad-left">
          <output className="evs-typed" aria-live="polite">
            {digits === '' ? <span className="evs-faint">{row.words}</span> : shown(row, digits)}
            <i />
          </output>
          {row.help ? <small>{row.help}</small> : null}
          <p>
            <small>OFFICIAL</small> <b>{official}</b>
          </p>
          {problem ? (
            <p className="evs-pad-bad" role="alert">
              {problem}
            </p>
          ) : null}
        </div>
        <div className="evs-keys">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
            <button key={d} type="button" onClick={() => press(d)}>
              {d}
            </button>
          ))}
          <button type="button" className="small" onClick={() => setDigits('')}>
            CLEAR
          </button>
          <button type="button" onClick={() => press('0')}>
            0
          </button>
          <button type="button" aria-label="Delete the last digit" onClick={() => setDigits((s) => s.slice(0, -1))}>
            <Icon name="backspace" size={18} />
          </button>
        </div>
      </div>
    </Modal>
  );
}
