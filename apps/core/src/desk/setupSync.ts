import { canonicalize, type AnyEnvelope, type DeskTeamsSet, type EnvelopeInput } from '@openarena/event-log';
import type { EventSettings, OpenArenaState, StoredEvent, Team } from '@openarena/domain';
import type { Engine } from '../allinone/engine.js';
import type { EventStore } from './eventStore.js';

/** The settings the log carries for an event: event.json without the wizard stamp. */
export function settingsFromStored(stored: StoredEvent): EventSettings {
  const { wizardCompletedAt: _done, ...settings } = stored;
  return settings;
}

/** The team list the log carries: no private notes, no program id. */
function loggedTeams(teams: readonly Team[]): DeskTeamsSet['teams'] {
  return teams.map((t) => ({ number: t.number, displayName: t.displayName, shortName: t.shortName, pronunciation: t.pronunciation, city: t.city, region: t.region, pitLocation: t.pitLocation }));
}

export interface SetupSyncDeps {
  events: EventStore;
  program: string;
  eventKey: string;
  state: () => OpenArenaState;
  append: (input: EnvelopeInput) => AnyEnvelope;
  engine: Pick<Engine, 'catchUpRankedTeams' | 'catchUpRankings'>;
}

/**
 * Brings the log up to date with the setup files. event.json and teams.json
 * are what the setup pages edit; the log is what scoring, rankings, and the
 * screens read. Only the event this log is for is copied, and only after the
 * wizard is done.
 */
export function syncSetup({ events, program, eventKey, state, append, engine }: SetupSyncDeps): void {
  let stored = events.event;
  if (!stored?.wizardCompletedAt || stored.eventKey !== eventKey) return;
  const base = { program, eventKey, source: 'openarena', confidence: 'authoritative' as const, by: 'admin' };
  // A recount logs its event level first, so after a full disk or a stop halfway the log's level is the right one.
  const level = state().scoring.recounts?.filter((r) => r.level !== undefined).at(-1)?.level;
  if (level !== undefined && stored.eventTier !== level) {
    stored = { ...stored, eventTier: level };
    try {
      events.saveEvent(stored);
    } catch {
      // The log has it. The next change or start writes the file.
    }
  }
  // The wizard chose the mode; the log records it once.
  if (stored.fieldSystemMode && state().mode.fieldMode === null) {
    append({ ...base, visibility: 'public', type: 'event.mode.set', data: { fieldMode: stored.fieldSystemMode, previous: null, ...(stored.fieldSystemSource ? { fieldSystem: stored.fieldSystemSource } : {}), official: stored.official, reason: 'Set in the first-run wizard.' } });
    append({ ...base, visibility: 'private', type: 'desk.mode.changed', data: { byRole: 'admin', afterMatch: null } });
  }
  const settings = settingsFromStored(stored);
  if (canonicalize(settings) !== canonicalize(state().event.settings)) {
    append({ ...base, visibility: 'private', type: 'desk.event.set', data: { settings, byRole: 'admin' } as never });
  }
  const teams = loggedTeams(events.teams);
  const logged = state().teams;
  if (canonicalize(teams) !== canonicalize(logged.order.map((n) => logged.byNumber[n]))) {
    append({ ...base, visibility: 'private', type: 'desk.teams.set', data: { teams, byRole: 'admin' } as never });
  }
  engine.catchUpRankedTeams();
  // A recount whose ranking did not get saved. A disk that is still full never keeps the event from opening.
  if (state().scoring.recounts) {
    try {
      engine.catchUpRankings();
    } catch {
      // The Results page says so, and the next post writes it too.
    }
  }
}
