import type { ReactNode } from 'react';
import { allianceCountNow, officialCountNow, officialSelection, rollCallView, selectionChangesFrom, selectionSettings, type OpenArenaState, type SelectionSettings as Values } from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import type { useAction } from '../allinone/client.js';
import { Ico, mmss } from './stage.js';

type Pack = Pick<SeasonPack, 'alliances' | 'playoffFormats'>;
interface Props {
  state: OpenArenaState;
  pack: Pack;
  act: ReturnType<typeof useAction>;
}
const COUNTS = [2, 3, 4, 5, 6, 7, 8];

/** The event settings: the same values, and the same save, as the Event page. */
function useSetting({ state, pack, act }: Props) {
  const s = selectionSettings(state, pack);
  const off = officialSelection(pack);
  const set = (change: Partial<Values>) => {
    // Only what differs from this page, with what it was: another desk may have changed the rest.
    const changes = selectionChangesFrom(s, change);
    if (!act.busy && changes.length > 0) void act.run('/api/event/rules', { changes });
  };
  return { s, off, set };
}

function Pick<T>({ value, official, options, onPick, disabled }: { value: T; official: T; options: Array<[T, ReactNode]>; onPick: (v: T) => void; disabled?: boolean }) {
  return (
    <>
      {options.map(([v, label], i) => (
        <button key={i} type="button" className={v === value ? (v === official ? 'on' : 'on cx') : ''} aria-pressed={v === value} disabled={disabled} onClick={() => onPick(v)}>
          {label}
        </button>
      ))}
    </>
  );
}

const Changed = ({ yes }: { yes: boolean }) => (yes ? <em className="ps-cg">CHANGED</em> : null);

/** Teams per alliance, how many alliances, who picks first, and the rule about skipped captains. Locked once selection starts. */
export function AllianceSettings(p: Props) {
  const { state, pack } = p;
  const { s, off, set } = useSetting(p);
  const lock = state.playoffs.selection.status !== 'none';
  const run = state.playoffs.selection.run;
  const play = off.size;
  const official = officialCountNow(state, pack) ?? 2;
  const own = allianceCountNow(state, pack);
  const count = run?.count ?? own.count;
  const teams = rollCallView(state).teams.filter((t) => t.st !== 'left').length;
  const max = Math.floor(teams / s.size);
  const order = (down: boolean) => (down ? `1 TO ${count}` : `${count} TO 1`);
  return (
    <div className={`ps ps-set${lock ? ' locked' : ''}`}>
      <section>
        <h2>
          TEAMS PER ALLIANCE <Changed yes={s.size !== off.size} />
          <small>{`OFFICIAL ${off.size}`}</small>
        </h2>
        <div className="sizes">
          <Pick
            value={s.size}
            official={off.size}
            disabled={lock}
            onPick={(size) => set({ size })}
            options={[play, play + 1].map((k) => [
              k,
              <span key={k}>
                <b>{k}</b>
                <span className="robots">
                  {Array.from({ length: k }, (_, i) => (
                    <i key={i} className={i >= play ? 'out' : ''}>
                      {i + 1}
                    </i>
                  ))}
                </span>
                <small>{k > play ? `${play} PLAY, 1 SITS OUT` : play === 2 ? 'BOTH PLAY' : `ALL ${play} PLAY`}</small>
              </span>,
            ])}
          />
        </div>
      </section>
      <section>
        <h2>
          ALLIANCES <Changed yes={run ? count !== official : own.set && count !== official} />
          <small>{`OFFICIAL ${official}`}</small>
        </h2>
        <div className="counts">
          <Pick value={count} official={official} disabled={lock} onPick={(n) => set({ count: n === own.auto ? null : n })} options={COUNTS.map((n) => [n, <span key={n} className={n > max ? 'many' : ''}>{n}</span>])} />
        </div>
        <p>
          <b>{count * s.size}</b> teams in alliances. <b>{teams}</b> can play.
        </p>
        {!run && own.problem ? (
          <p className="why">
            <Ico n="warn" />
            {`Selection cannot start. ${own.problem.join(' ')}`}
          </p>
        ) : count > max ? (
          <p className="why">
            <Ico n="warn" />
            {`Some alliances will have fewer than ${s.size} teams.`}
          </p>
        ) : null}
      </section>
      <section>
        <h2>WHO PICKS FIRST</h2>
        {Array.from({ length: s.size - 1 }, (_, i) => (
          <div key={i} className="round">
            <span>{`ROUND ${i + 1}`}</span>
            <Pick value={s.down[i]!} official={off.down[i]!} disabled={lock} onPick={(d) => set({ down: s.down.map((x, j) => (j === i ? d : x)).slice(0, play) })} options={[[true, order(true)], [false, order(false)]]} />
            <small>{`OFFICIAL ${order(off.down[i]!)}`}</small>
          </div>
        ))}
      </section>
      <section>
        <h2>
          SKIPPED CAPTAINS <Changed yes={s.skippedCaptains !== off.skippedCaptains} />
          <small>{`OFFICIAL ${off.skippedCaptains ? 'YES' : 'NO'}`}</small>
        </h2>
        <p>May an alliance that was skipped invite a captain who was skipped too?</p>
        <div className="round two">
          <Pick value={s.skippedCaptains} official={off.skippedCaptains} disabled={lock} onPick={(v) => set({ skippedCaptains: v })} options={[[false, 'NO'], [true, 'YES']]} />
        </div>
      </section>
      <footer className="ps-foot">
        <span>
          {lock ? (
            <>
              <Ico n="lock" /> LOCKED SINCE SELECTION STARTED
            </>
          ) : (
            'LOCKS WHEN SELECTION STARTS'
          )}
        </span>
        {lock ? <span className="late">RESTART SELECTION OPENS IT AGAIN</span> : null}
      </footer>
    </div>
  );
}

function Row({ name, sub, changed, official, children }: { name: string; sub?: string; changed: boolean; official: string; children: ReactNode }) {
  return (
    <div className={`ps-row${changed ? ' ch' : ''}`}>
      <span>
        <b>{name}</b>
        {changed ? <Changed yes /> : sub ? <small>{sub}</small> : null}
      </span>
      <div className="c">{children}</div>
      <span className="of">
        <small>OFFICIAL</small>
        {official}
      </span>
    </div>
  );
}

function Stepper({ label, value, step, min, max, disabled, onSet }: { label: string; value: number; step: number; min: number; max: number; disabled?: boolean; onSet: (v: number) => void }) {
  const to = (v: number) => onSet(Math.min(max, Math.max(min, v)));
  return (
    <>
      <button type="button" aria-label={`${label}, less`} disabled={disabled || value <= min} onClick={() => to(value - step)}>
        <Ico n="minus" />
      </button>
      <output aria-label={label}>{mmss(value * 1000)}</output>
      <button type="button" aria-label={`${label}, more`} disabled={disabled || value >= max} onClick={() => to(value + step)}>
        <Ico n="plus" />
      </button>
    </>
  );
}

/** The pick clock, its breaks, and its warning. A change counts from the next clock on. */
export function ClockSettings(p: Props) {
  const { s, off, set } = useSetting(p);
  const none = !off.clockOn;
  const time = (v: number) => (none || v === 0 ? 'NONE' : mmss(v * 1000));
  const onOff = (value: boolean, official: boolean, key: 'clockOn' | 'sound', disabled = false) => <Pick value={value} official={official} disabled={disabled} onPick={(v) => set({ [key]: v })} options={[[true, 'ON'], [false, 'OFF']]} />;
  return (
    <div className="ps ps-times">
      <Row name="PICK CLOCK" changed={s.clockOn !== off.clockOn} official={off.clockOn ? 'ON' : 'OFF'}>
        {onOff(s.clockOn, off.clockOn, 'clockOn')}
      </Row>
      {Array.from({ length: s.size - 1 }, (_, i) => (
        <Row key={i} name={s.size > 2 ? `ROUND ${i + 1}, EACH PICK` : 'EACH PICK'} changed={s.clockOn && !none && s.pickSec[i] !== off.pickSec[i]} official={time(off.pickSec[i]!)}>
          <Stepper label={`Round ${i + 1}, each pick`} value={s.pickSec[i]!} step={5} min={5} max={600} disabled={!s.clockOn} onSet={(v) => set({ pickSec: s.pickSec.map((x, j) => (j === i ? v : x)).slice(0, off.size) })} />
        </Row>
      ))}
      <Row name="BREAK BEFORE SELECTION" changed={s.breakBeforeSec !== off.breakBeforeSec} official={off.breakBeforeSec ? mmss(off.breakBeforeSec * 1000) : 'NONE'}>
        <Stepper label="Break before selection" value={s.breakBeforeSec} step={60} min={0} max={3600} onSet={(v) => set({ breakBeforeSec: v })} />
      </Row>
      {s.size > 2 ? (
        <Row name="BREAK BETWEEN ROUNDS" changed={s.breakSec !== off.breakSec} official={off.breakSec ? mmss(off.breakSec * 1000) : 'NONE'}>
          <Stepper label="Break between rounds" value={s.breakSec} step={30} min={0} max={3600} onSet={(v) => set({ breakSec: v })} />
        </Row>
      ) : null}
      <Row name="WARNING, TIME LEFT" changed={s.warnSec !== off.warnSec} official={none ? 'NONE' : mmss(off.warnSec * 1000)}>
        <Stepper label="Warning, time left" value={s.warnSec} step={5} min={0} max={60} disabled={!s.clockOn} onSet={(v) => set({ warnSec: v })} />
      </Row>
      <Row name="WARNING SOUND" sub="On the audience screen, after one click on it" changed={s.sound !== off.sound} official={none ? 'NONE' : 'ON'}>
        {onOff(s.sound, off.sound, 'sound', !s.clockOn)}
      </Row>
      <Row name="NEXT CLOCK STARTS" changed={s.autoSec !== null} official={none ? 'NONE' : 'BY HAND'}>
        <Pick value={s.autoSec === null} official disabled={!s.clockOn} onPick={(hand) => set({ autoSec: hand ? null : 10 })} options={[[true, 'BY HAND'], [false, 'BY ITSELF']]} />
        {s.autoSec !== null ? <Stepper label="Wait before the next clock" value={s.autoSec} step={s.autoSec >= 20 ? 10 : 5} min={5} max={30} onSet={(v) => set({ autoSec: v })} /> : null}
      </Row>
      <footer className="ps-foot">
        <span>{s.clockOn ? 'CHANGES START WITH THE NEXT CLOCK' : 'THE SCREEN SHOWS WHO PICKS, WITH NO TIME'}</span>
        <span className="end">
          <button type="button" onClick={() => set({ clockOn: off.clockOn, pickSec: off.pickSec.slice(0, off.size), breakBeforeSec: off.breakBeforeSec, breakSec: off.breakSec, warnSec: off.warnSec, sound: off.sound, autoSec: off.autoSec })}>
            USE THE OFFICIAL VALUES
          </button>
        </span>
      </footer>
    </div>
  );
}
