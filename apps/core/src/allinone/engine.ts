/**
 * The all-in-one engine: every command that changes the event goes through
 * here, is checked against the match state machine and the event's settings,
 * and is written to the event log. State is only ever what the log says.
 *
 * Each command returns the events it wrote, or a plain sentence saying why it
 * was refused. Nothing here touches a surface or the network.
 */

import { LOCAL_EVENT_KEY_PATTERN, formatAt, type AnyEnvelope, type Confidence, type EnvelopeInput, type FieldMode, type Visibility } from '@fieldside/event-log';
import {
  STATE_WORDS,
  buildCommit,
  checkScheduleQuality,
  commitBlockers,
  computeStandings,
  defaultStations,
  entryProblems,
  flattenBreakdown,
  generateSchedule,
  breakdownFromFlat,
  importTeamsCsv,
  isInProgress,
  mergeEntries,
  nextMatchState,
  says,
  shapeFromProfile,
  HEAD_REFEREE_STATION,
  FIELD_STATION_SIDE,
  type EventSettings,
  type FieldsideState,
  type MatchAction,
  type MatchRecord,
  type Role,
  type ScheduleRequest,
  type ScorerStationDefinition,
  type Standings,
  type HostKind,
  type MergedEntries,
} from '@fieldside/domain';
import type { MatchLevel, ProgramProfile, SeasonPack } from '@fieldside/schemas';
import { matchLengthSec } from '@fieldside/schemas';
import type { StationPack } from '../state/slices/scoring.js';
import { seqKey } from '../state/slices/scoring.js';
import type { PackRegistry } from './packs.js';

export type CommandResult<T = unknown> =
  | { ok: true; events: AnyEnvelope[]; body?: T }
  | { ok: false; status: number; says: string; problems?: string[] };

export interface EngineDeps {
  append: (input: EnvelopeInput) => AnyEnvelope;
  state: () => FieldsideState;
  now: () => Date;
  packs: PackRegistry;
  /** Program and event key from the core's config, used until the event is saved. */
  program: string;
  eventKey: string;
}

/** Who is asking: the roles this session holds. */
export interface Actor {
  roles: readonly Role[];
}

const refuse = (says: string, status = 409, problems?: string[]): CommandResult<never> => ({ ok: false, status, says, ...(problems ? { problems } : {}) });

/** Seconds a scorer station counts as signed in after its last heartbeat. */
export const PRESENCE_WINDOW_MS = 20_000;

const HOST_KINDS: readonly HostKind[] = ['groundworkInHouse', 'groundworkPublic', 'teamHostedPractice', 'otherHost'];

function has(actor: Actor, ...roles: Role[]): boolean {
  return roles.some((r) => actor.roles.includes(r));
}

/** The opaque role reference written in `by`. */
function byOf(actor: Actor, prefer: Role[]): string {
  return prefer.find((r) => actor.roles.includes(r)) ?? actor.roles[0] ?? 'unknown';
}

export class Engine {
  /** Last heartbeat per scorer station, in ms. Presence is not logged. */
  readonly presence = new Map<string, number>();

  constructor(private readonly d: EngineDeps) {}

  // -------------------------------------------------------------------------
  // Context
  // -------------------------------------------------------------------------

  get state(): FieldsideState {
    return this.d.state();
  }

  settings(): EventSettings | null {
    return this.state.event.settings;
  }

  pack(): SeasonPack | null {
    return this.d.packs.pack(this.settings()?.seasonPackId);
  }

  profile(): ProgramProfile | null {
    return this.d.packs.profile(this.settings()?.programId ?? this.d.program);
  }

  eventKey(): string {
    return this.settings()?.eventKey ?? this.d.eventKey;
  }

  program(): string {
    return this.settings()?.programId ?? this.d.program;
  }

  /** Side ids for the event's play shape. */
  sideIds(): string[] {
    const profile = this.profile();
    if (!profile) return [];
    return shapeFromProfile(profile, (this.settings()?.tables ?? []).map((t) => t.tableId)).sideIds;
  }

  headToHead(): boolean {
    return this.profile()?.shape.kind === 'alliance';
  }

  stations(): ScorerStationDefinition[] {
    const s = this.settings();
    const pack = this.pack();
    if (!s || !pack) return [];
    return s.scorerStations.length > 0 ? s.scorerStations : defaultStations(pack, this.sideIds());
  }

  #write(type: string, data: object, opts: { visibility: Visibility; by?: string; matchKey?: string | null; matchClock?: number | null; confidence?: Confidence; source?: string; at?: string }): AnyEnvelope {
    return this.d.append({
      program: this.program(),
      eventKey: this.eventKey(),
      source: opts.source ?? 'fieldside',
      confidence: opts.confidence ?? 'authoritative',
      visibility: opts.visibility,
      type,
      data: data as Record<string, unknown>,
      ...(opts.by ? { by: opts.by } : {}),
      ...(opts.matchKey !== undefined ? { matchKey: opts.matchKey } : {}),
      ...(opts.matchClock !== undefined ? { matchClock: opts.matchClock } : {}),
      ...(opts.at ? { at: opts.at } : {}),
    });
  }

  /** Writes a private desk record (backups, settings changes) with the event's program and key. */
  writeDesk(type: 'desk.backup.written' | 'desk.config.changed' | 'desk.backup.restored', data: object, by?: string): AnyEnvelope {
    return this.#write(type, data, { visibility: 'private', ...(by ? { by } : {}) });
  }

  /** Refusal when the engine may not score: no event, no pack, or not all-in-one. */
  #scoringGate(): CommandResult<never> | null {
    if (!this.settings()) return refuse(says('aio.eventNotSetUp'));
    if (!this.pack()) return refuse(says('aio.packMissing'));
    if (this.state.mode.fieldMode !== 'allInOne') {
      return refuse(this.state.mode.fieldMode === 'linked' ? says('mode.linkedStandby') : says('aio.notAllInOne'));
    }
    return null;
  }

  #match(matchKey: unknown): MatchRecord | null {
    return typeof matchKey === 'string' ? (this.state.matches.byKey[matchKey] ?? null) : null;
  }

  #canMove(record: MatchRecord, action: MatchAction): string | null {
    const r = nextMatchState(record.state, action);
    return r.ok ? null : `Match ${record.match.matchKey}: ${r.reason}`;
  }

  // -------------------------------------------------------------------------
  // Event, mode, and teams
  // -------------------------------------------------------------------------

  /**
   * Problems the scoring engine sees in settings the setup pages are about to
   * save: the event tier, fields, and scorer stations against the pack and the
   * program's sides. Empty when there is no pack chosen yet.
   */
  settingsProblems(s: EventSettings): string[] {
    const problems: string[] = [];
    const profile = this.d.packs.profile(s.programId);
    const pack = this.d.packs.pack(s.seasonPackId);
    if (!profile || !pack) return problems;
    if (s.eventTier && !pack.eventTiers.includes(s.eventTier)) problems.push(`The event tier must be one of ${pack.eventTiers.join(', ')}.`);
    const fields = s.fields ?? [];
    if (fields.some((f) => typeof f?.fieldId !== 'string' || !/^[A-Za-z0-9-]{1,16}$/.test(f.fieldId) || typeof f.label !== 'string')) {
      problems.push('Each field needs a short id (letters, digits, dashes) and a label.');
    }
    if (new Set(fields.map((f) => f.fieldId)).size !== fields.length) problems.push('Two fields share an id.');
    const sideIds = shapeFromProfile(profile, (s.tables ?? []).map((t) => t.tableId)).sideIds;
    const stations = s.scorerStations ?? [];
    for (const st of stations) {
      if (typeof st?.stationId !== 'string' || !/^[A-Za-z0-9-]{1,16}$/.test(st.stationId) || st.stationId === HEAD_REFEREE_STATION) {
        problems.push('Each scorer station needs a short id (letters, digits, dashes).');
      } else if (st.side !== FIELD_STATION_SIDE && !sideIds.includes(st.side)) {
        problems.push(`Scorer station ${st.stationId} scores "${st.side}", which is not a side here. Use ${[...sideIds, FIELD_STATION_SIDE].join(', ')}.`);
      }
    }
    if (new Set(stations.map((x) => x.stationId)).size !== stations.length) problems.push('Two scorer stations share an id.');
    return problems;
  }

  /** Problems with a new team list: every team in a published match must stay on it. */
  teamListProblems(numbers: readonly string[]): string[] {
    const keep = new Set(numbers);
    const scheduled = new Set(this.state.matches.order.flatMap((k) => this.state.matches.byKey[k]!.match.sides.flatMap((x) => x.teams)));
    const dropped = [...scheduled].filter((t) => !keep.has(t));
    return dropped.length > 0 ? [`Teams ${dropped.join(', ')} are in the published schedule but not in this list. Keep them in the list.`] : [];
  }

  /** Saves the event settings. Robot-control fields keep their saved values; the robot lane owns them. */
  setEvent(actor: Actor, input: Partial<EventSettings>): CommandResult {
    if (!has(actor, 'admin')) return refuse(says('auth.needRole'), 403);
    const prev = this.settings();
    const problems: string[] = [];
    const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v.trim() : fallback);
    const eventKey = str(input.eventKey, prev?.eventKey ?? this.d.eventKey);
    if (!LOCAL_EVENT_KEY_PATTERN.test(eventKey)) problems.push('The event key is 3 to 64 lowercase letters, digits, and dashes, such as shop-scrimmage-1.');
    const name = str(input.name, prev?.name);
    if (name.length < 1 || name.length > 80) problems.push('The event name is 1 to 80 characters.');
    const shortName = str(input.shortName, prev?.shortName) || name.slice(0, 12);
    if (shortName.length > 12) problems.push('The short name is at most 12 characters.');
    const programId = str(input.programId, prev?.programId ?? this.d.program);
    const profile = this.d.packs.profile(programId);
    if (!profile) problems.push(`Fieldside has no program profile called "${programId}".`);
    const seasonPackId = str(input.seasonPackId, prev?.seasonPackId);
    const pack = this.d.packs.pack(seasonPackId);
    if (!pack) problems.push('Choose a season pack Fieldside has.');
    else if (profile && pack.programId !== programId) problems.push(`The season pack "${pack.gameName}" is for a different program.`);
    const hostKind = (input.hostKind ?? prev?.hostKind ?? 'groundworkInHouse') as HostKind;
    if (!HOST_KINDS.includes(hostKind)) problems.push('Choose who hosts the event.');
    const fields = Array.isArray(input.fields) ? input.fields : (prev?.fields ?? [{ fieldId: '1', label: 'Field 1' }]);
    if (fields.length === 0 || fields.some((f) => typeof f?.fieldId !== 'string' || !/^[A-Za-z0-9-]{1,16}$/.test(f.fieldId) || typeof f.label !== 'string')) {
      problems.push('Each field needs a short id (letters, digits, dashes) and a label.');
    }
    if (new Set(fields.map((f) => f.fieldId)).size !== fields.length) problems.push('Two fields share an id.');
    const tables = Array.isArray(input.tables) ? input.tables : (prev?.tables ?? []);
    const stations = Array.isArray(input.scorerStations) ? input.scorerStations : (prev?.scorerStations ?? []);
    const sideIds = profile ? shapeFromProfile(profile, tables.map((t) => t.tableId)).sideIds : [];
    for (const st of stations) {
      if (typeof st?.stationId !== 'string' || !/^[A-Za-z0-9-]{1,16}$/.test(st.stationId) || st.stationId === HEAD_REFEREE_STATION) {
        problems.push('Each scorer station needs a short id (letters, digits, dashes).');
      } else if (st.side !== FIELD_STATION_SIDE && !sideIds.includes(st.side)) {
        problems.push(`Scorer station ${st.stationId} scores "${st.side}", which is not a side here. Use ${[...sideIds, FIELD_STATION_SIDE].join(', ')}.`);
      }
    }
    if (new Set(stations.map((s) => s.stationId)).size !== stations.length) problems.push('Two scorer stations share an id.');
    const official = input.official === undefined ? (prev?.official ?? false) : input.official === true;
    if (official && this.state.mode.fieldMode === 'allInOne') problems.push(says('mode.officialLinkedOnly'));
    const eventTier = str(input.eventTier, prev?.eventTier ?? 'standard');
    if (pack && !pack.eventTiers.includes(eventTier)) problems.push(`The event tier must be one of ${pack.eventTiers.join(', ')}.`);
    const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
    const startDate = str(input.startDate, prev?.startDate ?? '');
    const endDate = str(input.endDate, prev?.endDate ?? startDate);
    if (startDate && !isDate(startDate)) problems.push('The start date is a date such as 2027-02-06.');
    if (endDate && !isDate(endDate)) problems.push('The end date is a date such as 2027-02-06.');
    if (problems.length > 0) return refuse('The event settings were not saved.', 422, problems);

    const settings: EventSettings = {
      eventKey,
      name,
      shortName,
      startDate,
      endDate,
      timeZone: str(input.timeZone, prev?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone),
      programId,
      seasonPackId,
      eventTier,
      fieldSystemMode: this.state.mode.fieldMode,
      fieldSystemSource: this.state.mode.fieldSystem,
      official,
      hostKind,
      hostName: str(input.hostName, prev?.hostName ?? ''),
      venueName: input.venueName === undefined ? (prev?.venueName ?? null) : str(input.venueName) || null,
      playoffFormat: input.playoffFormat === undefined ? (prev?.playoffFormat ?? null) : input.playoffFormat,
      allianceCount: input.allianceCount === undefined ? (prev?.allianceCount ?? null) : input.allianceCount,
      fields: fields.map((f) => ({ fieldId: f.fieldId, label: f.label.trim().slice(0, 40) })),
      tables: tables.map((t) => ({ tableId: t.tableId, label: t.label })),
      language: 'en',
      scorerStations: stations.map((s) => ({ stationId: s.stationId, label: String(s.label ?? s.stationId).slice(0, 40), side: s.side, fields: Array.isArray(s.fields) ? s.fields.map(String) : [] })),
      backupLocationLabel: prev?.backupLocationLabel ?? null,
      robotControl: prev?.robotControl ?? 'off',
      fieldLeadRefs: prev?.fieldLeadRefs ?? {},
      safetyTestRecords: prev?.safetyTestRecords ?? [],
    };
    const ev = this.#write('desk.event.set', { settings, byRole: byOf(actor, ['admin']) }, { visibility: 'private', by: 'admin' });
    return { ok: true, events: [ev] };
  }

  /** Sets the field system mode, only between matches, with a typed reason. */
  setMode(actor: Actor, input: { fieldMode?: unknown; fieldSystem?: unknown; reason?: unknown }): CommandResult {
    if (!has(actor, 'admin')) return refuse(says('auth.needRole'), 403);
    const s = this.settings();
    if (!s) return refuse(says('aio.eventNotSetUp'));
    const fieldMode = input.fieldMode;
    if (fieldMode !== 'linked' && fieldMode !== 'allInOne') return refuse('Choose linked or all-in-one.', 422);
    if (fieldMode === 'allInOne' && s.official) return refuse(says('mode.officialLinkedOnly'));
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason.length < 3 || reason.length > 200) return refuse('Type a reason for the change (3 to 200 characters).', 422);
    const busy = this.state.matches.order.map((k) => this.state.matches.byKey[k]!).find((m) => isInProgress(m.state));
    if (busy) {
      return refuse(`The mode cannot change while match ${busy.match.matchKey} is ${STATE_WORDS[busy.state]}. Post, abort, or unload it first.`);
    }
    let fieldSystem: string | undefined;
    if (fieldMode === 'linked') {
      const options = this.profile()?.fieldSystems ?? [];
      fieldSystem = typeof input.fieldSystem === 'string' ? input.fieldSystem : options[0]?.source;
      if (!fieldSystem || !options.some((o) => o.source === fieldSystem)) {
        return refuse(options.length === 0 ? 'This program has no field system Fieldside can link to.' : `Choose the field system: ${options.map((o) => o.label).join(', ')}.`, 422);
      }
    }
    const previous = this.state.mode.fieldMode;
    if (previous === fieldMode && (fieldMode === 'allInOne' || this.state.mode.fieldSystem === fieldSystem)) return refuse('The event is already in that mode.');
    const lastPosted = [...this.state.matches.order].reverse().find((k) => this.state.matches.byKey[k]!.state === 'posted') ?? null;
    const events = [
      this.#write('event.mode.set', { fieldMode, previous, ...(fieldSystem ? { fieldSystem } : {}), official: s.official, reason }, { visibility: 'public', by: 'admin' }),
      this.#write('desk.mode.changed', { byRole: 'admin', afterMatch: lastPosted }, { visibility: 'private', by: 'admin' }),
      this.#write('desk.event.set', { settings: { ...s, fieldSystemMode: fieldMode as FieldMode, fieldSystemSource: fieldSystem ?? null }, byRole: 'admin' }, { visibility: 'private', by: 'admin' }),
    ];
    return { ok: true, events };
  }

  importTeams(actor: Actor, csv: unknown): CommandResult<{ count: number; notes: string[] }> {
    if (!has(actor, 'admin')) return refuse(says('auth.needRole'), 403);
    const profile = this.profile();
    if (!this.settings() || !profile) return refuse(says('aio.eventNotSetUp'));
    if (typeof csv !== 'string' || csv.length > 512 * 1024) return refuse('Paste or choose a CSV file of at most 512 KB.', 422);
    const r = importTeamsCsv(csv, profile);
    if (r.problems.length > 0) return refuse('The team list was not imported.', 422, r.problems);
    const numbers = new Set(r.teams.map((t) => t.number));
    const scheduled = new Set(this.state.matches.order.flatMap((k) => this.state.matches.byKey[k]!.match.sides.flatMap((s) => s.teams)));
    const dropped = [...scheduled].filter((t) => !numbers.has(t));
    if (dropped.length > 0) return refuse(`Teams ${dropped.join(', ')} are in the published schedule but not in this list. Keep them in the list.`, 422);
    const ev = this.#write('desk.teams.set', { teams: r.teams, byRole: 'admin' }, { visibility: 'private', by: 'admin' });
    return { ok: true, events: [ev], body: { count: r.teams.length, notes: r.notes } };
  }

  // -------------------------------------------------------------------------
  // Schedule
  // -------------------------------------------------------------------------

  generateSchedule(actor: Actor, input: Partial<ScheduleRequest> & { iterations?: number }): CommandResult<{ draftId: string }> {
    if (!has(actor, 'admin')) return refuse(says('auth.needRole'), 403);
    const gate = this.#scoringGate();
    if (gate) return gate;
    const s = this.settings()!;
    const pack = this.pack()!;
    const profile = this.profile()!;
    const level = (input.level ?? 'qualification') as MatchLevel;
    if (!profile.matchLevels.includes(level)) return refuse(`This program has no ${level} level.`, 422);
    if (this.state.schedule.publishedLevels.includes(level)) {
      return refuse(`A ${level} schedule is already published. After publishing, change single matches instead of generating again.`);
    }
    const teams = this.state.teams.order;
    if (teams.length === 0) return refuse(says('aio.noTeams'));
    const fieldIds = Array.isArray(input.fieldIds) && input.fieldIds.length > 0 ? input.fieldIds.map(String) : s.fields.map((f) => f.fieldId);
    const unknownField = fieldIds.find((f) => !s.fields.some((x) => x.fieldId === f));
    if (unknownField) return refuse(`Field "${unknownField}" is not in the event settings.`, 422);
    const cycleTimeSec = typeof input.cycleTimeSec === 'number' ? input.cycleTimeSec : Math.max(matchLengthSec(pack) + pack.fieldResetSec, 300);
    const spacing = cycleTimeSec / fieldIds.length;
    const minGapMatches =
      typeof input.minGapMatches === 'number' ? input.minGapMatches : Math.max(1, Math.ceil((pack.schedule.minTurnaroundMin * 60 + matchLengthSec(pack)) / spacing) - 1);
    const req: ScheduleRequest = {
      level,
      teams: [...teams],
      matchesPerTeam: typeof input.matchesPerTeam === 'number' ? input.matchesPerTeam : pack.schedule.matchesPerTeamDefault,
      fieldIds,
      cycleTimeSec,
      startAt: typeof input.startAt === 'string' && input.startAt ? input.startAt : this.#nowIso(),
      breaks: Array.isArray(input.breaks) ? input.breaks : [],
      minGapMatches,
      seed: typeof input.seed === 'string' && input.seed ? input.seed.slice(0, 40) : this.d.now().getTime().toString(36),
    };
    const shape = shapeFromProfile(profile, s.tables.map((t) => t.tableId));
    const r = generateSchedule(req, shape, {
      surrogateMatchIndex: pack.schedule.surrogateMatchIndex,
      ...(typeof input.iterations === 'number' ? { iterations: input.iterations } : {}),
    });
    if (!r.ok) return refuse('The schedule was not generated.', 422, r.problems);
    const draft = r.draft;
    const ev = this.#write(
      'schedule.generated',
      { level, method: draft.method, seed: draft.seed, matchesPerTeam: req.matchesPerTeam, draftId: draft.draftId, request: req, matches: draft.matches, quality: draft.quality },
      { visibility: 'private', by: 'admin' },
    );
    return { ok: true, events: [ev], body: { draftId: draft.draftId } };
  }

  publishSchedule(actor: Actor, input: { draftId?: unknown; acceptFailedChecks?: unknown }): CommandResult {
    if (!has(actor, 'admin')) return refuse(says('auth.needRole'), 403);
    const gate = this.#scoringGate();
    if (gate) return gate;
    const draft = typeof input.draftId === 'string' ? this.state.schedule.drafts[input.draftId] : undefined;
    if (!draft) return refuse('There is no draft with that id. Generate a schedule first.', 404);
    const level = draft.request.level;
    if (this.state.schedule.publishedLevels.includes(level)) return refuse(`A ${level} schedule is already published.`);
    // Check again against the team list now, in case it changed since the draft.
    const shape = shapeFromProfile(this.profile()!, this.settings()!.tables.map((t) => t.tableId));
    const quality = checkScheduleQuality(draft.matches, { ...draft.request }, shape);
    const known = new Set(this.state.teams.order);
    const missing = [...new Set(draft.matches.flatMap((m) => m.sides.flatMap((s) => s.teams)))].filter((t) => !known.has(t));
    if (missing.length > 0) return refuse(`Teams ${missing.join(', ')} are no longer in the team list. Generate the schedule again.`);
    const failed = quality.filter((q) => !q.passed);
    if (failed.length > 0 && input.acceptFailedChecks !== true) {
      return refuse('Some quality checks did not pass. Read them, then publish anyway or generate again with a new seed.', 409, failed.map((q) => q.says));
    }
    const ev = this.#write('schedule.published', { level, matches: draft.matches }, { visibility: 'public', by: 'admin' });
    return { ok: true, events: [ev] };
  }

  // -------------------------------------------------------------------------
  // Match control
  // -------------------------------------------------------------------------

  #restoreGate(): CommandResult<never> | null {
    return this.state.ops.restoredAwaitingConfirm ? refuse(says('backup.restoredConfirm')) : null;
  }

  loadMatch(actor: Actor, input: { matchKey?: unknown; fieldId?: unknown }): CommandResult {
    if (!has(actor, 'desk')) return refuse(says('auth.needRole'), 403);
    const gate = this.#scoringGate() ?? this.#restoreGate();
    if (gate) return gate;
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const why = this.#canMove(record, 'load');
    if (why) return refuse(why);
    const fieldId = typeof input.fieldId === 'string' ? input.fieldId : record.match.fieldId;
    if (!this.settings()!.fields.some((f) => f.fieldId === fieldId)) return refuse(`Field "${fieldId}" is not in the event settings.`, 422);
    const busyKey = this.state.matches.onField[fieldId];
    const busy = busyKey ? this.state.matches.byKey[busyKey] : undefined;
    if (busy && busy.match.matchKey !== record.match.matchKey && isInProgress(busy.state)) {
      return refuse(`Match ${busy.match.matchKey} is still ${STATE_WORDS[busy.state]} on this field. Post or unload it first.`);
    }
    const ev = this.#write(
      'match.loaded',
      { matchKey: record.match.matchKey, fieldId, sides: record.match.sides, isReplay: record.state === 'replayPending' },
      { visibility: 'public', by: 'desk', matchKey: record.match.matchKey },
    );
    return { ok: true, events: [ev] };
  }

  unloadMatch(actor: Actor, input: { matchKey?: unknown }): CommandResult {
    if (!has(actor, 'desk')) return refuse(says('auth.needRole'), 403);
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const why = this.#canMove(record, 'unload');
    if (why) return refuse(why);
    if (record.state === 'aborted' && !has(actor, 'official') && !this.#deskDecidesReplays()) {
      return refuse('What happens to a stopped match is the Official\'s decision. Sign in with the Official code.', 403);
    }
    return { ok: true, events: [this.#write('match.unloaded', { matchKey: record.match.matchKey }, { visibility: 'public', by: byOf(actor, ['desk', 'official']), matchKey: record.match.matchKey })] };
  }

  /** Scorer stations not seen in the presence window. */
  missingStations(): string[] {
    const t = this.d.now().getTime();
    return this.stations()
      .map((s) => s.stationId)
      .filter((id) => t - (this.presence.get(id) ?? 0) > PRESENCE_WINDOW_MS);
  }

  startMatch(actor: Actor, input: { matchKey?: unknown; override?: unknown }): CommandResult<{ startMs: number }> {
    if (!has(actor, 'desk')) return refuse(says('auth.needRole'), 403);
    const gate = this.#scoringGate() ?? this.#restoreGate();
    if (gate) return gate;
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const why = this.#canMove(record, 'start');
    if (why) return refuse(why);
    const missing = this.missingStations();
    const events: AnyEnvelope[] = [];
    if (missing.length > 0) {
      if (input.override !== true) {
        return refuse(`A start needs every scorer station signed in. Not signed in: ${missing.join(', ')}. An Official can start anyway.`);
      }
      if (!has(actor, 'official')) return refuse('Starting without every scorer station needs the Official code.', 403);
      events.push(this.#write('desk.match.startOverride', { matchKey: record.match.matchKey, missing, byRole: 'official' }, { visibility: 'private', by: 'official', matchKey: record.match.matchKey }));
    }
    const pack = this.pack()!;
    const startMs = this.d.now().getTime();
    const at = this.#nowIso();
    events.push(this.#write('match.started', { matchKey: record.match.matchKey, fieldId: record.match.fieldId }, { visibility: 'public', by: 'desk', matchKey: record.match.matchKey, matchClock: 0, at }));
    const first = [...pack.periods].sort((a, b) => a.startSec - b.startSec)[0];
    if (first && first.startSec === 0) {
      events.push(this.#write('match.period', { matchKey: record.match.matchKey, period: first.id, startsAt: at }, { visibility: 'public', matchKey: record.match.matchKey, matchClock: 0, at }));
    }
    return { ok: true, events, body: { startMs } };
  }

  /** Written by the match timer at each period boundary. */
  timerPeriod(matchKey: string, period: string, startsAt: string, matchClock: number): CommandResult {
    const record = this.#match(matchKey);
    if (!record || record.state !== 'running' || record.period === period) return refuse('Not running.');
    return { ok: true, events: [this.#write('match.period', { matchKey, period, startsAt }, { visibility: 'public', matchKey, matchClock })] };
  }

  /** Written by the match timer at the end of the last period, or by the desk to end early. */
  endMatch(actor: Actor | 'timer', input: { matchKey?: unknown }): CommandResult {
    if (actor !== 'timer' && !has(actor, 'desk')) return refuse(says('auth.needRole'), 403);
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const why = this.#canMove(record, 'end');
    if (why) return refuse(why);
    const pack = this.pack();
    return {
      ok: true,
      events: [
        this.#write('match.ended', { matchKey: record.match.matchKey }, {
          visibility: 'public',
          by: actor === 'timer' ? 'timer' : 'desk',
          matchKey: record.match.matchKey,
          ...(pack ? { matchClock: matchLengthSec(pack) } : {}),
        }),
      ],
    };
  }

  #deskDecidesReplays(): boolean {
    // EQ15: at a team-hosted practice with no adult Official, the desk decides replays and aborts.
    return this.settings()?.hostKind === 'teamHostedPractice';
  }

  abortMatch(actor: Actor, input: { matchKey?: unknown }): CommandResult {
    if (!has(actor, 'official') && !(this.#deskDecidesReplays() && has(actor, 'desk'))) {
      return refuse('An abort needs the Official code. At a team-hosted practice the desk may abort.', 403);
    }
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const why = this.#canMove(record, 'abort');
    if (why) return refuse(why);
    return { ok: true, events: [this.#write('match.aborted', { matchKey: record.match.matchKey }, { visibility: 'public', by: byOf(actor, ['official', 'desk']), matchKey: record.match.matchKey })] };
  }

  /** An Official sets a reviewed or stopped match for a replay. */
  replayMatch(actor: Actor, input: { matchKey?: unknown }): CommandResult {
    if (!has(actor, 'official') && !(this.#deskDecidesReplays() && has(actor, 'desk'))) {
      return refuse('A replay decision needs the Official code. At a team-hosted practice the desk may decide.', 403);
    }
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const why = this.#canMove(record, 'replay');
    if (why) return refuse(why);
    const role = byOf(actor, ['official', 'desk']);
    return { ok: true, events: [this.#write('score.review.decided', { matchKey: record.match.matchKey, decision: 'replay', reviewerRole: role }, { visibility: 'public', by: role, matchKey: record.match.matchKey })] };
  }

  /** An Official decides a stopped match is scored from what was played. */
  resumeMatch(actor: Actor, input: { matchKey?: unknown }): CommandResult {
    if (!has(actor, 'official') && !(this.#deskDecidesReplays() && has(actor, 'desk'))) {
      return refuse('Scoring a stopped match from what was played needs the Official code.', 403);
    }
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const why = this.#canMove(record, 'resume');
    if (why) return refuse(why);
    const role = byOf(actor, ['official', 'desk']);
    return { ok: true, events: [this.#write('desk.match.resumed', { matchKey: record.match.matchKey, byRole: role }, { visibility: 'private', by: role, matchKey: record.match.matchKey })] };
  }

  postMatch(actor: Actor, input: { matchKey?: unknown }): CommandResult {
    if (!has(actor, 'desk')) return refuse(says('auth.needRole'), 403);
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const why = this.#canMove(record, 'post');
    if (why) return refuse(why);
    return { ok: true, events: [this.#write('match.posted', { matchKey: record.match.matchKey }, { visibility: 'public', by: 'desk', matchKey: record.match.matchKey })] };
  }

  // -------------------------------------------------------------------------
  // Scorer stations
  // -------------------------------------------------------------------------

  heartbeat(actor: Actor, stationId: unknown): CommandResult<{ known: boolean }> {
    if (!has(actor, 'scorer', 'desk', 'official')) return refuse(says('auth.needRole'), 403);
    if (typeof stationId !== 'string' || !this.stations().some((s) => s.stationId === stationId)) return refuse('That scorer station is not set up for this event.', 404);
    this.presence.set(stationId, this.d.now().getTime());
    return { ok: true, events: [], body: { known: true } };
  }

  /**
   * One station's end-of-match breakdown. Durable delivery: the tablet keeps
   * every entry with a per-station sequence number until acknowledged; the
   * core drops anything at or below the highest number it already logged.
   */
  scoreEntry(actor: Actor, input: { matchKey?: unknown; stationId?: unknown; device?: unknown; seq?: unknown; values?: unknown; enteredAt?: unknown }): CommandResult<{ duplicate: boolean; rev: number }> {
    if (!has(actor, 'scorer')) return refuse(says('auth.needRole'), 403);
    const gate = this.#scoringGate();
    if (gate) return gate;
    const station = this.stations().find((s) => s.stationId === input.stationId);
    if (!station) return refuse('That scorer station is not set up for this event.', 404);
    const device = typeof input.device === 'string' && /^[A-Za-z0-9_-]{4,40}$/.test(input.device) ? input.device : null;
    const seq = typeof input.seq === 'number' && Number.isInteger(input.seq) && input.seq > 0 ? input.seq : null;
    if (!device || !seq) return refuse('The entry is missing its tablet id or sequence number. Reload the scorer page.', 422);
    this.presence.set(station.stationId, this.d.now().getTime());
    const seen = this.state.scoring.stationSeq[seqKey(station.stationId, device)] ?? 0;
    const record = this.#match(input.matchKey);
    if (seq <= seen) return { ok: true, events: [], body: { duplicate: true, rev: this.state.scoring.entries[String(input.matchKey)]?.[station.stationId]?.rev ?? 0 } };
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    if (record.state !== 'running' && record.state !== 'scoring') {
      return refuse(`Match ${record.match.matchKey} is ${STATE_WORDS[record.state]}, so scorer entries are closed. Tell the head referee.`);
    }
    const values = input.values;
    if (!values || typeof values !== 'object' || Array.isArray(values)) return refuse('The entry has no values.', 422);
    const problems = entryProblems(this.pack()!, station, record.match.sides, values as Record<string, unknown>);
    if (problems.length > 0) return refuse('The entry was not saved.', 422, problems);
    const rev = (this.state.scoring.entries[record.match.matchKey]?.[station.stationId]?.rev ?? 0) + 1;
    const enteredAt = typeof input.enteredAt === 'string' && !Number.isNaN(Date.parse(input.enteredAt)) ? input.enteredAt : this.#nowIso();
    const pack: StationPack = { stationId: station.stationId, device, seq, flat: values as StationPack['flat'], enteredAt };
    const by = `scorer:${station.stationId}`;
    const ev = this.#write('score.scorer.committed', { matchKey: record.match.matchKey, side: station.side, scorerRole: by, rev, pack }, { visibility: 'private', by, matchKey: record.match.matchKey });
    return { ok: true, events: [ev], body: { duplicate: false, rev } };
  }

  // -------------------------------------------------------------------------
  // Head referee review and commit
  // -------------------------------------------------------------------------

  /** Everything the head referee panel shows for one match. */
  reviewView(matchKey: string): (MergedEntries & { blockers: string[]; totals: Record<string, number>; record: MatchRecord }) | null {
    const record = this.#match(matchKey);
    const pack = this.pack();
    if (!record || !pack) return null;
    const merged = mergeEntries(pack, record.match.sides, this.stations(), this.state.scoring.entries[matchKey] ?? {}, this.state.scoring.lost[matchKey] ?? {});
    const commit = buildCommit(pack, record.match.sides, merged.breakdown, { headToHead: this.headToHead(), tier: this.settings()?.eventTier ?? 'standard' });
    return { ...merged, blockers: commitBlockers(merged), totals: Object.fromEntries(commit.sides.map((s) => [s.id, s.score])), record };
  }

  #reviewer(actor: Actor): string | null {
    if (has(actor, 'official')) return 'official';
    if (has(actor, 'desk')) return 'desk';
    return null;
  }

  startReview(actor: Actor, input: { matchKey?: unknown }): CommandResult {
    const role = this.#reviewer(actor);
    if (!role) return refuse('Review needs the desk or Official code.', 403);
    const gate = this.#scoringGate();
    if (gate) return gate;
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const why = this.#canMove(record, 'beginReview');
    if (why) return refuse(why);
    return { ok: true, events: [this.#write('score.review.started', { matchKey: record.match.matchKey, reviewerRole: role }, { visibility: 'public', by: role, matchKey: record.match.matchKey })] };
  }

  /** The head referee sets values on the panel, with a reason. A null value clears an earlier adjustment. */
  adjust(actor: Actor, input: { matchKey?: unknown; values?: unknown; reason?: unknown }): CommandResult {
    const role = this.#reviewer(actor);
    if (!role) return refuse('Review needs the desk or Official code.', 403);
    const gate = this.#scoringGate();
    if (gate) return gate;
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    if (record.state !== 'scoring' && record.state !== 'underReview') {
      return refuse(`Match ${record.match.matchKey} is ${STATE_WORDS[record.state]}. A committed score changes only through a correction.`);
    }
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason.length < 3 || reason.length > 200) return refuse('Type a reason for the change (3 to 200 characters).', 422);
    const values = input.values;
    if (!values || typeof values !== 'object' || Array.isArray(values)) return refuse('The change has no values.', 422);
    const set: Record<string, unknown> = {};
    const cleared: string[] = [];
    for (const [k, v] of Object.entries(values)) (v === null ? cleared.push(k) : (set[k] = v));
    const problems = entryProblems(this.pack()!, { stationId: HEAD_REFEREE_STATION, side: FIELD_STATION_SIDE, fields: [] }, record.match.sides, set);
    if (problems.length > 0) return refuse('The change was not saved.', 422, problems);
    const prev = this.state.scoring.entries[record.match.matchKey]?.[HEAD_REFEREE_STATION];
    const flat: Record<string, unknown> = { ...(prev?.flat ?? {}), ...set };
    for (const k of cleared) delete flat[k];
    const rev = (prev?.rev ?? 0) + 1;
    const pack = { stationId: HEAD_REFEREE_STATION, device: 'panel', seq: rev, flat, enteredAt: this.#nowIso(), reason };
    const ev = this.#write('score.scorer.committed', { matchKey: record.match.matchKey, side: FIELD_STATION_SIDE, scorerRole: HEAD_REFEREE_STATION, rev, pack }, { visibility: 'private', by: role, matchKey: record.match.matchKey });
    return { ok: true, events: [ev] };
  }

  markStationLost(actor: Actor, input: { matchKey?: unknown; stationId?: unknown; reason?: unknown }): CommandResult {
    const role = this.#reviewer(actor);
    if (!role) return refuse('Review needs the desk or Official code.', 403);
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    if (!this.stations().some((s) => s.stationId === input.stationId)) return refuse('That scorer station is not set up for this event.', 404);
    if (record.state !== 'scoring' && record.state !== 'underReview') return refuse(`Match ${record.match.matchKey} is ${STATE_WORDS[record.state]}.`);
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason.length < 3 || reason.length > 200) return refuse('Type why the station is lost (3 to 200 characters).', 422);
    const ev = this.#write('desk.score.stationLost', { matchKey: record.match.matchKey, stationId: input.stationId, reason, byRole: role }, { visibility: 'private', by: role, matchKey: record.match.matchKey });
    return { ok: true, events: [ev] };
  }

  returnToScorers(actor: Actor, input: { matchKey?: unknown }): CommandResult {
    const role = this.#reviewer(actor);
    if (!role) return refuse('Review needs the desk or Official code.', 403);
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const why = this.#canMove(record, 'return');
    if (why) return refuse(why);
    return { ok: true, events: [this.#write('score.review.decided', { matchKey: record.match.matchKey, decision: 'returned', reviewerRole: role }, { visibility: 'public', by: role, matchKey: record.match.matchKey })] };
  }

  #parseDq(record: MatchRecord, dq: unknown): { teams: string[] } | { problems: string[] } {
    if (dq === undefined || dq === null) return { teams: [] };
    if (!Array.isArray(dq)) return { problems: ['Disqualified teams are a list of team numbers.'] };
    const inMatch = new Set(record.match.sides.flatMap((s) => s.teams));
    const bad = dq.filter((t) => typeof t !== 'string' || !inMatch.has(t));
    return bad.length > 0 ? { problems: [`Teams ${bad.map(String).join(', ')} are not in match ${record.match.matchKey}.`] } : { teams: [...new Set(dq as string[])] };
  }

  /** Approves and commits: the result becomes the event's record. */
  commit(actor: Actor, input: { matchKey?: unknown; dq?: unknown }): CommandResult {
    const role = this.#reviewer(actor);
    if (!role) return refuse('Commit needs the desk or Official code.', 403);
    const gate = this.#scoringGate();
    if (gate) return gate;
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    if (record.state !== 'scoring' && record.state !== 'underReview') {
      return refuse(`Match ${record.match.matchKey} is ${STATE_WORDS[record.state]}. ${record.state === 'committed' || record.state === 'posted' ? 'A committed score changes only through a correction.' : ''}`.trim());
    }
    const dq = this.#parseDq(record, input.dq);
    if ('problems' in dq) return refuse('The result was not committed.', 422, dq.problems);
    const view = this.reviewView(record.match.matchKey)!;
    if (view.blockers.length > 0) return refuse('The result cannot be committed yet.', 409, view.blockers);
    const pack = this.pack()!;
    const matchKey = record.match.matchKey;
    const events: AnyEnvelope[] = [];
    if (record.state === 'scoring') events.push(this.#write('score.review.started', { matchKey, reviewerRole: role }, { visibility: 'public', by: role, matchKey }));
    const c = buildCommit(pack, record.match.sides, view.breakdown, { dq: dq.teams, headToHead: this.headToHead(), tier: this.settings()!.eventTier });
    events.push(this.#write('score.review.decided', { matchKey, decision: 'approved', reviewerRole: role }, { visibility: 'public', by: role, matchKey }));
    events.push(this.#write('score.final', { matchKey, official: true, sides: c.sides, ...(c.result ? { result: c.result } : {}), pack: c.pack }, { visibility: 'public', by: role, matchKey }));
    events.push(this.#write('match.committed', { matchKey }, { visibility: 'public', by: role, matchKey }));
    events.push(this.#writeRankings());
    return { ok: true, events };
  }

  // -------------------------------------------------------------------------
  // Corrections and disputes
  // -------------------------------------------------------------------------

  standings(): Standings {
    const pack = this.pack();
    const order = this.state.matches.order;
    const quals = order.filter((k) => this.state.matches.byKey[k]!.match.level === 'qualification');
    const results = quals.map((k) => this.state.scoring.results[k]).filter((r) => r !== undefined);
    const lastCommitted = [...quals].reverse().find((k) => this.state.scoring.results[k]) ?? null;
    const teams = [...new Set([...this.state.teams.order, ...quals.flatMap((k) => this.state.matches.byKey[k]!.match.sides.flatMap((s) => s.teams))])];
    if (!pack) return { asOfMatch: null, official: true, rows: [], randomSeed: this.eventKey() };
    return computeStandings(pack, results, teams, { seed: this.eventKey(), asOfMatch: lastCommitted, official: true });
  }

  #writeRankings(): AnyEnvelope {
    const st = this.standings();
    return this.#write(
      'rankings.updated',
      {
        asOfMatch: st.asOfMatch,
        official: true,
        rows: st.rows.map((r) => ({
          team: r.team,
          rank: r.rank,
          record: { wins: r.wins, losses: r.losses, ties: r.ties },
          pack: { rankingScore: r.rankingScore, matchesCounted: r.matchesCounted, tiebreakers: r.tiebreakers },
        })),
      },
      { visibility: 'public' },
    );
  }

  /**
   * A committed score changes only here: Official role, a written reason, and
   * before and after values. A correction after the next match has started
   * needs a second confirmation that names what it changes.
   */
  correct(actor: Actor, input: { matchKey?: unknown; values?: unknown; dq?: unknown; reason?: unknown; confirm?: unknown }): CommandResult<{ rankChanges: string[] }> {
    if (!has(actor, 'official')) return refuse('A correction to a committed score needs the Official code.', 403);
    const gate = this.#scoringGate();
    if (gate) return gate;
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const before = this.state.scoring.results[record.match.matchKey];
    if (!before || (record.state !== 'committed' && record.state !== 'posted')) return refuse(`Match ${record.match.matchKey} has no committed result to correct.`);
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason.length < 3 || reason.length > 200) return refuse('Type a reason for the correction (3 to 200 characters).', 422);
    const pack = this.pack()!;
    const values = (input.values ?? {}) as Record<string, unknown>;
    if (typeof values !== 'object' || Array.isArray(values)) return refuse('The correction values are not readable.', 422);
    const problems = entryProblems(pack, { stationId: HEAD_REFEREE_STATION, side: FIELD_STATION_SIDE, fields: [] }, record.match.sides, values);
    const dqIn = input.dq === undefined ? before.sides.flatMap((s) => s.disqualified) : input.dq;
    const dq = this.#parseDq(record, dqIn);
    if ('problems' in dq) problems.push(...dq.problems);
    if (problems.length > 0 || 'problems' in dq) return refuse('The correction was not saved.', 422, problems);
    const flat = { ...flattenBreakdown(before.breakdown), ...(values as Record<string, never>) };
    const breakdown = breakdownFromFlat(pack, record.match.sides, flat);
    const c = buildCommit(pack, record.match.sides, breakdown, { dq: dq.teams, headToHead: this.headToHead(), tier: this.settings()!.eventTier });
    const unchanged = JSON.stringify(c.pack.breakdown) === JSON.stringify(before.breakdown) && JSON.stringify(c.pack.dq) === JSON.stringify(Object.fromEntries(before.sides.map((s) => [s.id, s.disqualified])));
    if (unchanged) return refuse('The correction changes nothing.', 422);

    // Second confirmation: the next match has started (or anything later has).
    const idx = this.state.matches.order.indexOf(record.match.matchKey);
    const later = this.state.matches.order.slice(idx + 1).map((k) => this.state.matches.byKey[k]!).find((m) => m.state !== 'scheduled');
    const rankChanges = this.#rankChanges(record.match.matchKey, c);
    const needsConfirm = later !== undefined;
    if (needsConfirm && input.confirm !== true) {
      const what = rankChanges.length > 0 ? `It changes the ranking order: ${rankChanges.join('; ')}.` : 'It does not change the ranking order.';
      return refuse(`Match ${later.match.matchKey} has already started since this match. Confirm to apply the correction. ${what}`, 409, rankChanges);
    }
    const matchKey = record.match.matchKey;
    const events = [
      this.#write(
        'score.corrected',
        { matchKey, official: true, sides: c.sides, ...(c.result ? { result: c.result } : {}), pack: c.pack, reason, supersedes: before.eventId, secondConfirmation: needsConfirm },
        { visibility: 'public', by: 'official', matchKey },
      ),
    ];
    events.push(this.#writeRankings());
    return { ok: true, events, body: { rankChanges } };
  }

  /** Teams whose rank a correction would change, in words. */
  #rankChanges(matchKey: string, c: ReturnType<typeof buildCommit>): string[] {
    const pack = this.pack();
    if (!pack) return [];
    const now = this.standings();
    const results = this.state.matches.order
      .filter((k) => this.state.matches.byKey[k]!.match.level === 'qualification')
      .map((k) => {
        const r = this.state.scoring.results[k];
        if (!r || k !== matchKey) return r;
        return {
          ...r,
          sides: c.sides.map((s) => ({ id: s.id, teams: s.teams, score: s.score, disqualified: c.pack.dq[s.id] ?? [], surrogates: c.pack.surrogates[s.id] ?? [], rankingPoints: c.pack.rp[s.id] ?? {}, aggregates: c.pack.aggregates[s.id] ?? {} })),
          ...(c.result ? { result: c.result } : {}),
        };
      })
      .filter((r) => r !== undefined);
    const after = computeStandings(pack, results, now.rows.map((r) => r.team), { seed: this.eventKey(), asOfMatch: now.asOfMatch, official: true });
    const rankOf = new Map(after.rows.map((r) => [r.team, r.rank]));
    return now.rows.filter((r) => rankOf.get(r.team) !== r.rank).map((r) => `team ${r.team} from ${r.rank} to ${rankOf.get(r.team)}`);
  }

  dispute(actor: Actor, input: { matchKey?: unknown; team?: unknown; state?: unknown }): CommandResult {
    if (!has(actor, 'official')) return refuse('Disputes are recorded with the Official code.', 403);
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    if (typeof input.team !== 'string' || !record.match.sides.some((s) => s.teams.includes(input.team as string))) return refuse(`That team is not in match ${record.match.matchKey}.`, 422);
    if (input.state !== 'disputed' && input.state !== 'upheld' && input.state !== 'corrected') return refuse('A dispute is disputed, upheld, or corrected.', 422);
    return { ok: true, events: [this.#write('desk.score.dispute', { matchKey: record.match.matchKey, team: input.team, state: input.state }, { visibility: 'private', by: 'official', matchKey: record.match.matchKey })] };
  }

  /** After a restore, the head referee confirms the next match before anything starts. */
  confirmRestore(actor: Actor, input: { nextMatch?: unknown }): CommandResult {
    const role = this.#reviewer(actor);
    if (!role) return refuse('Confirming the next match needs the desk or Official code.', 403);
    if (!this.state.ops.restoredAwaitingConfirm) return refuse('Nothing is waiting for a confirmation.');
    const next = typeof input.nextMatch === 'string' ? input.nextMatch : null;
    if (next !== null && !this.#match(next)) return refuse(says('aio.matchNotFound'), 404);
    return { ok: true, events: [this.#write('desk.restore.confirmed', { nextMatch: next, byRole: role }, { visibility: 'private', by: role })] };
  }

  /** The next match that has not been played, in published order. */
  nextUnplayed(): string | null {
    return this.state.matches.order.find((k) => {
      const s = this.state.matches.byKey[k]!.state;
      return s === 'scheduled' || s === 'replayPending' || s === 'loaded';
    }) ?? null;
  }

  #nowIso(): string {
    return formatAt(this.d.now());
  }
}

