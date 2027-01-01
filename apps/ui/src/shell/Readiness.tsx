/**
 * The ready check: the wizard's last step and the first card on the
 * Overview read the same rows (packages/domain/src/readiness.ts). Display
 * only: it never blocks a start, Stop All, Emergency, Disable, or a team STOP.
 * The core itself asks before a start while the event log lost results (LogLoss.tsx).
 */

import {
  READY_ICON,
  READY_TONE_WORD,
  isLoopbackAddress,
  isPracticeMatch,
  readinessHeadline,
  readinessItems,
  type DeskInfo,
  type OpenArenaState,
  type ReadinessInput,
  type ReadyItem,
} from '@openarena/domain';
import { useDesk } from '../desk.js';
import { robotControlOffered } from '../lib/program.js';
import { usePoll } from '../pages/allinone/client.js';
import { logLossSays, readyHint } from './LogLoss.js';
import { useStopLabel } from './FieldKeys.js';
import { Icon } from './icons.js';
import { Card } from './pageKit.js';
import './Readiness.css';

/** The button on a row that needs a look, by the page that fixes it. */
export const GO_LABEL: Record<string, string> = {
  event: 'Go to Event',
  teams: 'Go to Teams',
  schedule: 'Go to Schedule',
  displays: 'Go to Displays',
  roles: 'Go to Roles and access',
  join: 'Go to Join codes',
  crew: 'Go to Crew',
  reports: 'Go to Reports and backup',
  robot: 'Go to Robot control',
};

/** What GET /api/readiness answers. */
export interface ReadinessLive {
  stations: Array<{ stationId: string; label: string; here: boolean; lastSeenMsAgo: number | null }>;
  backup: { label: string; isDefault: boolean; sameDrive: boolean; lastOk: boolean | null; lastAt: string | null } | null;
}

export function ReadinessList({ items, go }: { items: ReadyItem[]; go?: (page: string) => void }) {
  return (
    <ul className="ready-list">
      {items.map((x) => (
        <li key={x.id} className={`ready-item ${x.tone}`}>
          <span className="ready-glyph" aria-hidden="true">
            <Icon name={READY_ICON[x.tone]} size={16} />
          </span>
          <span className="sr-only">{READY_TONE_WORD[x.tone]}</span>
          <span className="ready-text">
            <strong>{x.label}</strong>
            <span className="ready-says">{x.says}</span>
          </span>
          {go && x.page && (x.tone === 'warn' || x.tone === 'err') && GO_LABEL[x.page] ? (
            <button type="button" className="btn small" onClick={() => go(x.page!)}>
              {GO_LABEL[x.page]}
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** Polls GET /api/readiness every 3 seconds. Any refusal (or an older core) gives null, so those rows wait. */
export function useReadiness(): ReadinessLive | null {
  const r = usePoll('/api/readiness', 3000);
  if (!r || !r.ok || !Array.isArray(r.stations)) return null;
  return { stations: r.stations as ReadinessLive['stations'], backup: (r.backup ?? null) as ReadinessLive['backup'] };
}

function lanOf(desk: DeskInfo): ReadinessInput['lan'] {
  const listening = desk.lan.endpoints.filter((e) => e.listening).map((e) => e.address);
  const failing = desk.lan.endpoints.find((e) => !e.listening);
  return { listening, pending: [], problem: listening.length === 0 && failing ? (failing.problem ?? null) : null };
}

/** The ready check on the Overview, from the desk, the state, and the live reply. */
export function readinessInput(desk: DeskInfo, state: OpenArenaState, live: ReadinessLive | null): ReadinessInput {
  return {
    linked: (state.mode.fieldMode ?? desk.event?.fieldSystemMode) === 'linked',
    crew: Boolean(state.crew?.setup),
    simulation: desk.simulation === true,
    teams: desk.teams.length,
    qualMatches: state.matches.order.filter((k) => state.matches.byKey[k]?.match.level === 'qualification').length,
    published: state.schedule.publishedLevels.some((l) => l !== 'practice'),
    lan: lanOf(desk),
    defaultCode: desk.adminCode.isDefault,
    wrongCodes: desk.wrongCodes,
    scorers: live ? live.stations.map((s) => ({ label: s.label, here: s.here })) : null,
    screens: desk.screens ? desk.screens.map((s) => ({ kind: s.kind, station: s.station, ...(s.sound === undefined ? {} : { sound: s.sound }) })) : null,
    logLoss: logLossSays(desk),
    backup: live?.backup ? { label: live.backup.label, isDefault: live.backup.isDefault, sameDrive: live.backup.sameDrive, lastOk: live.backup.lastOk } : null,
    robot: { offered: robotControlOffered(desk), setting: state.robot.setting?.value ?? 'off' },
  };
}

/** The ready check in the wizard, before Finish: networks saved but not served yet are pending, and nothing live is known. */
export function wizardReadinessInput(desk: DeskInfo): ReadinessInput {
  const lan = lanOf(desk);
  const pending = lan.listening.length === 0 ? desk.app.bindings.map((b) => b.address).filter((a) => !isLoopbackAddress(a)) : [];
  return {
    linked: desk.event?.fieldSystemMode === 'linked',
    teams: desk.teams.length,
    qualMatches: 0,
    published: false,
    lan: { ...lan, pending },
    defaultCode: desk.adminCode.isDefault,
    scorers: null,
    screens: null,
    backup: null,
    robot: { offered: robotControlOffered(desk), setting: desk.event?.robotControl ?? 'off' },
  };
}

export function ReadinessCard({ state }: { state: OpenArenaState }) {
  const { desk, go } = useDesk();
  const live = useReadiness();
  const stop = useStopLabel(state);
  const items = readinessItems(readinessInput(desk, state, live));
  const started = Object.values(state.matches.byKey).some((r) => r.startedAt !== null && !isPracticeMatch(r.match));
  const n = items.filter((x) => x.tone === 'warn' || x.tone === 'err').length;
  const badge = n === 0 ? <span className="badge ok"><Icon name="check" size={14} /> Ready</span> : <span className="badge warn"><Icon name="alert" size={14} /> {`${n} to check`}</span>;
  return (
    <Card title="Ready check" actions={badge}>
      <p className="ready-headline">{readinessHeadline(items, started)}</p>
      <ReadinessList items={items} go={go} />
      <p className="hint">{readyHint(desk, stop)}</p>
    </Card>
  );
}
