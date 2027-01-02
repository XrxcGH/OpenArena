import { canonicalize, type AnyEnvelope, type EnvelopeInput } from '@openarena/event-log';
import { crewForFields, crewForSeason, crewSetupProblems, placesProblem, startPlaces, startsInZone, tierWords, type EventSettings, type OpenArenaState, type StoredEvent, type Team } from '@openarena/domain';
import type { Engine } from '../allinone/engine.js';
import { loggedTeams, type EventStore } from './eventStore.js';

/** The settings the log carries for an event: event.json without the wizard stamp. */
export function settingsFromStored(stored: StoredEvent): EventSettings {
  const { wizardCompletedAt: _done, ...settings } = stored;
  return settings;
}

/** The event level that the saved qualification results are counted by, or undefined before the first one. From then on only a recount changes it. */
export function countedLevel(state: OpenArenaState): string | undefined {
  return Object.keys(state.scoring.results).some((k) => state.matches.byKey[k]?.match.level === 'qualification') ? state.event.settings?.eventTier : undefined;
}

export const tierLabel = (engine: Pick<Engine, 'seasonPack'>) => (tier: string): string => tierWords(engine.seasonPack()?.eventTiers ?? [], tier);

export interface SetupSyncDeps {
  events: EventStore;
  program: string;
  eventKey: string;
  state: () => OpenArenaState;
  append: (input: EnvelopeInput) => AnyEnvelope;
  /** Resolves once all that is logged is on the disk; rejects when the disk refused it. */
  saved: () => Promise<void>;
  engine: Pick<Engine, 'catchUpRankedTeams' | 'catchUpRankings' | 'seasonPack' | 'sideIds'>;
}

/**
 * Brings the log up to date with the setup files. event.json and teams.json
 * are what the setup pages edit; the log is what scoring, rankings, and the
 * screens read. Only the event this log is for is copied, and only after the
 * wizard is done.
 */
export function syncSetup({ events, program, eventKey, state, append, saved, engine }: SetupSyncDeps): void {
  let stored = events.event;
  if (!stored?.wizardCompletedAt || stored.eventKey !== eventKey) return;
  const base = { program, eventKey, source: 'openarena', confidence: 'authoritative' as const, by: 'admin' };
  const level = countedLevel(state());
  if (level !== undefined && (stored.eventTier || 'standard') !== (level || 'standard')) {
    // A recount logs its event level first, and event.json follows once that is saved. Without one, the log refused the level in event.json before the first result.
    if (state().scoring.recounts?.some((r) => r.level !== undefined)) events.saveLevel(level, saved).catch(() => undefined); // The disk refused the recount, so there is no new level.
    else events.takeLevel(level, tierLabel(engine));
    stored = { ...stored, eventTier: level };
  }
  // The wizard chose the mode; the log records it once.
  if (stored.fieldSystemMode && state().mode.fieldMode === null) {
    append({ ...base, visibility: 'public', type: 'event.mode.set', data: { fieldMode: stored.fieldSystemMode, previous: null, ...(stored.fieldSystemSource ? { fieldSystem: stored.fieldSystemSource } : {}), official: stored.official, reason: 'Set in the first-run wizard.' } });
    append({ ...base, visibility: 'private', type: 'desk.mode.changed', data: { byRole: 'admin', afterMatch: null } });
  }
  const settings = settingsFromStored(stored);
  const { settings: before, rules } = state().event;
  if (canonicalize(settings) !== canonicalize(before)) {
    // Another season has other settings, so the event starts from that season's own values. First: a crash after it makes the next start log the season too.
    if (before && before.seasonPackId !== settings.seasonPackId && rules && Object.keys(rules).length > 0) {
      append({ ...base, visibility: 'private', type: 'desk.settings.applied', data: { changes: Object.entries(rules).map(([key, from]) => ({ key, from, to: null })), byRole: 'admin' } as never });
    }
    // The matches keep their times on the clock, so the plan number on the sheets stays too. A field system sets its own times.
    // In the same line as the zone: a stop in between would leave the matches on the old one.
    const starts = before && before.timeZone !== settings.timeZone && state().mode.fieldMode !== 'linked' ? startsInZone(state(), before.timeZone, settings.timeZone) : [];
    append({ ...base, visibility: 'private', type: 'desk.event.set', data: { settings, ...(starts.length > 0 ? { starts } : {}), byRole: 'admin' } as never });
  }
  // Each field has a crew, so a field that was added gets one like the first field's.
  const crew = state().crew?.setup;
  if (crew && crew.fields.length > 0 && crew.fields.map((f) => f.fieldId).sort().join() !== settings.fields.map((f) => f.fieldId).sort().join()) {
    append({ ...base, visibility: 'private', type: 'desk.crew.set', data: { setup: crewForFields(crew, settings.fields.map((f) => f.fieldId)), byRole: 'admin' } as never });
  }
  // After another season the tablets would keep the old boxes, and a value on no tablet counts as zero. By what is wrong, not by the change, so a crash in between heals at the next start.
  const now = state().crew?.setup;
  const pack = engine.seasonPack();
  if (now && pack) {
    const c = { programId: settings.programId, pack, sideIds: engine.sideIds() };
    const fieldIds = settings.fields.map((f) => f.fieldId);
    const setup = crewSetupProblems(now, { ...c, fieldIds }).length > 0 ? crewForSeason(now, c) : now;
    if (canonicalize(setup) !== canonicalize(now)) {
      append({ ...base, visibility: 'private', type: 'desk.crew.set', data: { setup, byRole: 'admin' } as never });
    }
    // A place that scores now needs somebody there, as after a save of the crew. Also when the crew is right already: a stop may have come between the two.
    for (const f of setup.fields) {
      const placed = state().crew?.placed[f.fieldId];
      if (placed && placesProblem(f, placed) !== null) append({ ...base, visibility: 'private', type: 'desk.crew.placed', data: { fieldId: f.fieldId, places: startPlaces(f), cause: 'start', byRole: 'admin' } as never });
    }
  }
  logTeams({ events, program, eventKey, state, append }, events.teams);
  engine.catchUpRankedTeams();
  // A recount whose ranking did not get saved. Only at a start does this throw: a disk that is still full never keeps the event from opening.
  if (state().scoring.recounts) {
    try {
      engine.catchUpRankings();
    } catch {
      // The Results page says so, and the next post writes it too.
    }
  }
}

/** Logs a team list, unless the log has it or is not this event's. True when it did. */
export function logTeams({ events, program, eventKey, state, append }: Omit<SetupSyncDeps, 'saved' | 'engine'>, list: readonly Team[]): boolean {
  if (!events.setupComplete || events.event!.eventKey !== eventKey) return false;
  const teams = loggedTeams(list);
  const logged = state().teams;
  if (canonicalize(teams) === canonicalize(logged.order.map((n) => logged.byNumber[n]))) return false;
  append({ program, eventKey, source: 'openarena', confidence: 'authoritative', by: 'admin', visibility: 'private', type: 'desk.teams.set', data: { teams, byRole: 'admin' } as never });
  return true;
}
