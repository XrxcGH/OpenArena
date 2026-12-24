import { useState } from 'react';
import type { RuleValue, SettingRow } from '@openarena/domain';
import { GOAL_OFF, settingWords } from '@openarena/domain';
import { Icon } from '../../shell/icons.js';
import { NumberPad } from './NumberPad.js';
import type { Rules } from './rules.js';
import { Choices, Stepper } from './SettingLine.js';

/**
 * A value that is wrong after it locked, or a playoff rest changed during the
 * playoffs: why, and the admin code again. Points and bonuses also need the
 * head referee, for this one number: another number asks again.
 */
export function FixMistake({ row, rules, onClose }: { row: SettingRow; rules: Rules; onClose: () => void }) {
  const isFix = !row.lockState.open;
  const [value, setValue] = useState<RuleValue | null>(row.value);
  const [reason, setReason] = useState('');
  const [adminCode, setAdminCode] = useState('');
  const [agreedTo, setAgreedTo] = useState<RuleValue | null>(null);
  const [typing, setTyping] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const next: SettingRow = { ...row, value, words: settingWords(row, value) };
  const agreed = !isFix || (agreedTo !== null && agreedTo === value);
  const set = (_: SettingRow, v: RuleValue | null) => setValue(v);
  const missing = value === row.value ? 'SET THE NEW VALUE' : reason.trim().length < 3 ? 'WRITE WHY' : !agreed ? 'ASK THE HEAD REFEREE' : adminCode === '' ? 'TYPE THE ADMIN CODE' : null;
  const save = async () => {
    setBusy(true);
    const why = isFix ? await rules.fix(row.key, value!, { reason, adminCode, headRefereeAgreed: agreed }) : await rules.apply({ [row.key]: value }, { reason, adminCode });
    setBusy(false);
    setAdminCode('');
    if (why) return setProblem(why);
    onClose();
  };
  return (
    <>
      <div className="evs-fixpage">
        <section>
          <h2>{row.label}</h2>
          {row.kind === 'choice' ? <Choices row={next} off={busy} on={{ set }} /> : <Stepper row={next} off={busy} on={{ set, type: () => setTyping(true) }} />}
          {row.kind === 'goal' ? (
            <button type="button" className={value === GOAL_OFF ? 'evs-back' : 'evs-remove'} onClick={() => setValue(value === GOAL_OFF ? row.value === GOAL_OFF ? row.start : row.value : GOAL_OFF)}>
              {value === GOAL_OFF ? 'KEEP THE BONUS' : 'REMOVE THE BONUS'}
            </button>
          ) : null}
          <dl>
            <dt>NOW</dt>
            <dd>{row.words}</dd>
            <dt>NEW</dt>
            <dd className={value === row.value ? '' : 'new'}>{next.words}</dd>
            <dt>OFFICIAL</dt>
            <dd>{row.official}</dd>
          </dl>
          {row.key === 'event.tier' ? <p>The ranking bonuses get the official numbers of the new level.</p> : null}
          <p>{isFix ? 'No result is saved yet, so every match is scored with the new number.' : 'The new rest counts for the next matches.'}</p>
        </section>
        <section>
          <label htmlFor="fix-why">WHY</label>
          <input id="fix-why" className="input" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
          {isFix ? (
            <>
              <span className="evs-label">HEAD REFEREE</span>
              <button type="button" className={`evs-agree${agreed ? ' yes' : ''}`} aria-pressed={agreed} disabled={value === row.value || value === null} onClick={() => setAgreedTo(agreed ? null : value)}>
                {agreed ? <Icon name="check" /> : null}
                {agreed ? `SAID YES TO ${next.words}` : value === row.value ? 'SET THE NEW VALUE FIRST' : `PRESS WHEN THEY SAY YES TO ${next.words}`}
              </button>
            </>
          ) : null}
          <label htmlFor="fix-code">ADMIN CODE</label>
          <input id="fix-code" className="input" type="password" autoComplete="current-password" value={adminCode} onChange={(e) => setAdminCode(e.target.value)} />
          {problem ? (
            <p className="evs-pad-bad" role="alert">
              {problem}
            </p>
          ) : null}
        </section>
      </div>
      <footer className="evs-foot">
        <div>
          <b>{missing ?? 'READY TO SAVE'}</b>
        </div>
        <button type="button" onClick={onClose} disabled={busy}>
          CANCEL
        </button>
        <button type="button" className="evs-go" onClick={() => void save()} disabled={busy || missing !== null}>
          {isFix ? 'SAVE THE FIX' : 'SAVE'}
        </button>
      </footer>
      {typing ? (
        <NumberPad
          row={next}
          onClose={() => setTyping(false)}
          onDone={(v) => {
            setValue(v);
            setTyping(false);
          }}
        />
      ) : null}
    </>
  );
}
