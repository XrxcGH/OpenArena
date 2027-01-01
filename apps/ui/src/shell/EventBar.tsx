/**
 * The event bar (Kinetic's connection bar; the class names stay Kinetic's).
 * Left, the field link in words (linked mode only; the title bar and the status
 * bar carry the event); middle, KEPT COPY while the open event is a folder from
 * before a restore, the mode word, robot control when it is on, and
 * the match on each field with its state badge (the Matches table's); then,
 * after a rule at the right end of the fitted part, the time of day, labeled,
 * so it never reads as part of the match state; right, the theme, Hold event,
 * Stop All, and Emergency, in the order of every crew screen. It fits by levels,
 * dropping detail instead of wrapping. The three are never dropped and never
 * move: they sit outside the fitted part, which is the only part that can clip.
 */

import { useRef } from 'react';
import { matchName, matchShort, matchStateTone, matchStateWord, modeBadge, robotControlBadge, type DeskInfo, type OpenArenaState } from '@openarena/domain';
import { KEPT_COPY, keptCopySays } from '../lib/backupCompare.js';
import { fieldSystemLabel, modeWord } from '../lib/labels.js';
import { linkDown } from '../lib/link.js';
import { STOP_MATCH_LABEL, robotUiShown, runningMatches, stopMatchWords } from '../lib/program.js';
import { useStore } from '../lib/store.js';
import { timeOf } from '../lib/time.js';
import { HoldButton } from './Hold.js';
import { Icon } from './icons.js';
import { fieldStatus } from './status.js';
import { pressStopAll } from './stopPress.js';
import { useFitLevel } from './useFitLevel.js';

export type Theme = 'dark' | 'light';

/** Levels: 1 drops the wall clock, 2 the match states, 3 the field words. */
const MAX_LEVEL = 3;

export function EventBar({ state, desk, now, theme, onTheme, onEmergency }: { state: OpenArenaState; desk: DeskInfo; now: Date; theme: Theme; onTheme: () => void; onEmergency: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const event = desk.event;
  const mode = state.mode.fieldMode ?? event?.fieldSystemMode ?? null;
  const tz = event?.timeZone || undefined;
  const clock = timeOf(now, tz);
  const robotSetting = state.robot.setting?.value ?? 'off';
  const robotBadge = robotControlBadge(robotSetting);
  const field = fieldStatus(state, desk);
  const themeLabel = `Switch to the ${theme === 'dark' ? 'light' : 'dark'} mode`;
  const emergencySays = state.alerts.emergency ? 'The emergency banner is up. Opens the dialog to change or clear it.' : 'Opens the dialog to raise the emergency banner.';
  const onField = Object.entries(state.matches.onField).filter((e): e is [string, string] => Boolean(e[1]));
  const copySays = keptCopySays(desk.library, tz);
  const key = [mode, copySays, robotBadge, field.text, onField.map(([f, k]) => `${f}${k}${state.matches.byKey[k]?.state}`).join(), desk.app.experimental.ftcRobotControlUnverified].join('|');
  const level = useFitLevel(ref, MAX_LEVEL, key);
  // A program with no robot control (FRC): no robot badge, and the stop slot says what it does. Same slot, same press, no confirm.
  const robotUi = robotUiShown(desk, state);
  const stop = stopMatchWords(useStore(linkDown) ? null : runningMatches(state));

  return (
    <div className="connbar" aria-label="Event bar">
      <span className="connbar-desk">Desk</span>
      <div ref={ref} className="connbar-fit">
        {mode === 'linked' ? (
          <>
            <div className="connbar-group">
              <span className={`connbar-status statusbar-conn ${field.tone}`} role="status" aria-live="polite" title={field.text}>
                <span className="connbar-status-icon" aria-hidden="true">
                  <Icon name={field.icon} size={14} />
                </span>
                {level >= 3 ? <span className="sr-only">{field.text}</span> : field.text}
              </span>
            </div>
            <span className="sep" aria-hidden="true" />
          </>
        ) : null}
        <div className="connbar-group">
          {copySays ? (
            <span className="badge warn" title={copySays}>
              <Icon name="alert" size={14} /> {KEPT_COPY}
              <span className="sr-only">. {copySays}</span>
            </span>
          ) : null}
          <span className="badge info mode-badge" title={modeBadge(mode, fieldSystemLabel(desk, state.mode.fieldSystem ?? event?.fieldSystemSource))}>
            {modeWord(mode)}
          </span>
          {!robotUi ? null : robotBadge ? (
            <span className="badge warn" title="FTC robot control is experimental and unverified">
              <Icon name="alert" size={14} /> {robotBadge}
            </span>
          ) : desk.app.experimental.ftcRobotControlUnverified ? (
            <span className="badge warn"><Icon name="alert" size={14} /> Robot control switch: experimental</span>
          ) : null}
          {onField.map(([fieldId, k]) => {
            const m = state.matches.byKey[k];
            const s = m ?? { state: 'scheduled' as const };
            return (
              <span key={fieldId} className="connbar-match">
                <span className="chip mono" title={`Field ${fieldId}${m ? `: ${matchName(m.match)}` : ''}`}>
                  {m ? matchShort(m.match) : k}
                </span>
                {level < 2 ? <span className={`badge ${matchStateTone(s)} connbar-state`}>{matchStateWord(s)}</span> : null}
              </span>
            );
          })}
        </div>
        {level < 1 ? (
          <div className="connbar-group connbar-time" title={tz ? `Event time (${tz})` : 'The time of the OpenArena computer'}>
            <span className="sep" aria-hidden="true" />
            <span className="connbar-time-label">Time</span>
            <span className="connbar-clock connbar-clock-wall">{clock}</span>
          </div>
        ) : null}
      </div>
      <button type="button" className="btn ghost icon" aria-label={themeLabel} title={themeLabel} onClick={onTheme}>
        <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
      </button>
      {/* Stop All never asks to confirm, never moves, and works while any dialog is open, and so does Emergency. */}
      <div className="connbar-group connbar-stop-slot" data-slot="stop-all">
        <HoldButton hold={state.hold} />
        {/* The label never changes with state; the description says what the button opens. */}
        <button type="button" className="btn connbar-emergency" data-on={state.alerts.emergency ? '' : undefined} aria-haspopup="dialog" aria-describedby="connbar-emergency-says" title={emergencySays} onClick={onEmergency}>
          <Icon name="about" size={18} /> Emergency
        </button>
        <span id="connbar-emergency-says" className="sr-only">
          {emergencySays}
        </span>
        {/* Last at the far right, where it also stands when the desk can draw nothing else. */}
        <button
          type="button"
          className="btn stop connbar-stop-all"
          data-live={onField.some(([, k]) => state.matches.byKey[k]?.state === 'running') ? '' : undefined}
          {...(robotUi ? {} : { title: stop.says, 'aria-describedby': 'connbar-stop-says' })}
          onClick={() => pressStopAll(robotUi ? undefined : (n) => stopMatchWords(n).done)}
        >
          <Icon name="stop" size={18} /> {robotUi ? 'Stop All' : stop.label === STOP_MATCH_LABEL ? STOP_MATCH_LABEL : <span className="connbar-stop-many" data-one={STOP_MATCH_LABEL}>{stop.label}</span>}
        </button>
        {robotUi ? null : (
          <span id="connbar-stop-says" className="sr-only">
            {stop.says}
          </span>
        )}
      </div>
    </div>
  );
}
