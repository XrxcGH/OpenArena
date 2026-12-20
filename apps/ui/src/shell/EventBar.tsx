/**
 * The event bar (Kinetic's connection bar; the class names stay Kinetic's).
 * Left, the field link in words and the event; middle, the field system mode,
 * robot control when it is on, and the match on each field; right, the theme,
 * Emergency, and Stop All at the far right. It fits by levels, dropping detail
 * instead of wrapping. Emergency and Stop All are never dropped and never move:
 * the right cluster sits outside the fitted part, which is the only part that
 * can clip, and the Stop All slot keeps its width while robot control is off.
 */

import { useRef } from 'react';
import { STATE_WORDS, modeBadge, robotControlBadge, type DeskInfo, type OpenArenaState } from '@openarena/domain';
import { useDesk } from '../desk.js';
import { fieldSystemLabel } from '../lib/labels.js';
import { stopAll } from '../pages/robotApi.js';
import { Icon } from './icons.js';
import { fieldStatus } from './status.js';
import { useFitLevel } from './useFitLevel.js';

export type Theme = 'dark' | 'light';

/** Levels: 1 drops the event key, 2 the wall clock, 3 the event name, 4 the match states, 5 the field words. */
const MAX_LEVEL = 5;

export function EventBar({ state, desk, now, theme, onTheme, onEmergency }: { state: OpenArenaState; desk: DeskInfo; now: Date; theme: Theme; onTheme: () => void; onEmergency: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const { toast } = useDesk();
  const event = desk.event;
  const mode = state.mode.fieldMode ?? event?.fieldSystemMode ?? null;
  const tz = event?.timeZone || undefined;
  const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', ...(tz ? { timeZone: tz } : {}) }).format(now);
  const robotSetting = state.robot.setting?.value ?? 'off';
  const robotBadge = robotControlBadge(robotSetting);
  const robotLive = robotSetting !== 'off' || desk.app.experimental.ftcRobotControlUnverified;
  const field = fieldStatus(state, desk);
  const emergencySays = state.alerts.emergency ? 'The emergency banner is up. Opens the dialog to clear it.' : 'Opens the dialog to raise the emergency banner.';
  const onField = Object.entries(state.matches.onField).filter((e): e is [string, string] => Boolean(e[1]));
  const key = [event?.name, event?.eventKey, mode, robotBadge, field.text, onField.map(([f, k]) => `${f}${k}${state.matches.byKey[k]?.state}`).join(), robotLive].join('|');
  const level = useFitLevel(ref, MAX_LEVEL, key);

  return (
    <div className="connbar" aria-label="Event bar">
      <div ref={ref} className="connbar-fit">
        <div className="connbar-group">
          <span className={`connbar-status statusbar-conn ${field.tone}`} role="status" aria-live="polite" title={field.text}>
            <span className="connbar-status-icon" aria-hidden="true">
              {field.glyph}
            </span>
            {level >= 5 ? <span className="sr-only">{field.text}</span> : field.text}
          </span>
          {level < 3 ? (
            <strong className="truncate connbar-event" title={event?.name ?? undefined}>
              {event?.name || 'No event yet'}
            </strong>
          ) : null}
          {level < 1 && event?.eventKey ? <span className="chip">{event.eventKey}</span> : null}
        </div>
        <span className="sep" aria-hidden="true" />
        <div className="connbar-group">
          <span className="badge info mode-badge" title="Field system mode">
            {modeBadge(mode, fieldSystemLabel(desk, state.mode.fieldSystem ?? event?.fieldSystemSource))}
          </span>
          {robotBadge ? (
            <span className="badge warn" title="FTC robot control is experimental and unverified">
              ! {robotBadge}
            </span>
          ) : desk.app.experimental.ftcRobotControlUnverified ? (
            <span className="badge warn">! Robot control switch: experimental</span>
          ) : null}
          {onField.map(([fieldId, k]) => (
            <span key={fieldId} className="connbar-match">
              <span className="chip mono" title={`Field ${fieldId}`}>
                {k}
              </span>
              {level < 4 ? <span className="connbar-period">{STATE_WORDS[state.matches.byKey[k]?.state ?? 'scheduled']}</span> : null}
            </span>
          ))}
          {level < 2 ? (
            <span className="connbar-clock" title={tz ? `Event time (${tz})` : "This computer's time"}>
              {clock}
            </span>
          ) : null}
        </div>
      </div>
      <button type="button" className="btn ghost icon" aria-label={theme === 'dark' ? 'Use the light theme' : 'Use the dark theme'} title={theme === 'dark' ? 'Light theme' : 'Dark theme'} onClick={onTheme}>
        <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
      </button>
      {/* The label never changes with state; the description says what the button opens. */}
      <button type="button" className="btn warn small connbar-emergency" aria-haspopup="dialog" aria-describedby="connbar-emergency-says" title={emergencySays} onClick={onEmergency}>
        ! Emergency
      </button>
      <span id="connbar-emergency-says" className="sr-only">
        {emergencySays}
      </span>
      {/* Stop All sits at the far right whenever robot control could be live. It never asks to confirm. */}
      <div className="connbar-group connbar-stop-slot" data-slot="stop-all">
        {robotLive ? (
          <>
            <span className="sep" aria-hidden="true" />
            <button
              type="button"
              className="btn stop connbar-stop-all"
              onClick={() =>
                void stopAll().then((r) => {
                  if (r.refused.length > 0) for (const why of r.refused) toast(why, 'err');
                  else toast(r.says, 'info');
                })
              }
            >
              <span aria-hidden="true">✕</span> Stop All
            </button>
          </>
        ) : null}
      </div>
    </div>
  );
}
