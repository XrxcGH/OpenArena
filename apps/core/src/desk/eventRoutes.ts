/** Finishing the wizard, event settings, the field system mode, teams, and the events on this computer. */

import { canonicalize, type FieldMode } from '@openarena/event-log';
import { LEAD_SECS, RESULT_SECS, SHELTER_PLACE_MAX, blankEvent, datesSay, duplicateNumbers, eventSettingsProblems, matchName, modeSwitchRefusal, presetForHost, startingCrowd, numberTooHigh, parseTeamsCsv, pitsFreedBy, placeTyped, robotsMayRun, says, settingLock, setupLocked, teamProblems, wizardMissing, typedPitWords, withdrawnTeams, type StoredEvent, type Team } from '@openarena/domain';
import { packChoices, profileFor } from './catalog.js';
import type { DeskKit } from './kit.js';
import type { SwitchTarget } from './eventSwitch.js';
import { LIBRARY_SAYS } from './library.js';
import { BACKUP_SAYS } from '../allinone/backup.js';
import { updateRefusal } from '../update-hold.js';
import { MAX_BODY, json, refuse, str, type Ctx, type Handler } from './request.js';

/** Fields the Event page and the wizard may set here. Robot control has its own gated route; the mode has Switch mode. */
const EVENT_FIELDS = ['eventKey', 'name', 'shortName', 'startDate', 'endDate', 'timeZone', 'programId', 'seasonPackId', 'eventTier', 'fieldSystemMode', 'fieldSystemSource', 'official', 'hostKind', 'hostName', 'venueName', 'shelterPlace', 'playoffFormat', 'allianceCount', 'fields', 'tables', 'scorerStations', 'backupLocationLabel', 'groundworkCredit', 'eventTheme', 'pitList', 'resultSec', 'screenLeadSec'] as const;

/** What a person calls these fields when another desk changed one. */
const FIELD_NAMES: Record<(typeof EVENT_FIELDS)[number], string> = {
  eventKey: 'event key', name: 'event name', shortName: 'short name', startDate: 'first day', endDate: 'last day', timeZone: 'time zone', programId: 'program', seasonPackId: 'season', eventTier: 'event level',
  fieldSystemMode: 'field system', fieldSystemSource: 'field system', official: 'official or not', hostKind: 'host', hostName: 'host name', venueName: 'venue', shelterPlace: 'shelter place', playoffFormat: 'playoff format', allianceCount: 'alliances', fields: 'fields',
  tables: 'tables', scorerStations: 'scorer stations', backupLocationLabel: 'backup place', groundworkCredit: 'credit on screens', eventTheme: 'event theme', pitList: 'pit list', resultSec: 'time of a result', screenLeadSec: 'when a loaded match shows',
};
/** The ones whose value is words a person typed. */
const SHOWN = ['eventKey', 'name', 'shortName', 'startDate', 'endDate', 'timeZone', 'hostName', 'venueName', 'shelterPlace', 'backupLocationLabel'];
const sameValue = (a: unknown, b: unknown): boolean => canonicalize(a ?? null) === canonicalize(b ?? null);

function cleanTeam(t: Partial<Team>, programId: string): Team {
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  return {
    number: s(t.number),
    programId,
    displayName: s(t.displayName),
    shortName: s(t.shortName),
    pronunciation: s(t.pronunciation),
    city: s(t.city),
    region: s(t.region),
    pitLocation: s(t.pitLocation),
    notes: s(t.notes),
  };
}

/** Imported rows change only the file's columns of a team that is on the list, and add the rest. */
function mergeTeams(existing: Team[], incoming: Team[], columns: ReadonlyArray<keyof Team>): Team[] {
  const byNumber = new Map(existing.map((t) => [t.number, t]));
  for (const t of incoming) {
    const was = byNumber.get(t.number);
    byNumber.set(t.number, was ? { ...was, programId: t.programId, ...Object.fromEntries(columns.map((c) => [c, t[c]])) } : t);
  }
  return [...byNumber.values()];
}

export function eventRoutes({ deps, on, write, needAdmin, needDesk, noEventOpen, stepUp, configChanged, setupChanged }: DeskKit): void {
  on('POST', '/api/wizard/finish', async (ctx) => {
    if (noEventOpen(ctx) || !needAdmin(ctx)) return;
    const event = deps.events.event;
    const missing = wizardMissing(event, deps.access.hasCode());
    if (missing.length > 0 || !event) return refuse(ctx, 400, missing[0] ?? 'Finish every step first.', { problems: missing });
    if (!event.wizardCompletedAt) {
      const since = await deps.events.saveEvent({ ...event, crowd: event.crowd ?? startingCrowd(presetForHost(event.hostKind)), wizardCompletedAt: deps.now().toISOString() });
      if (since.length > 0) return refuse(ctx, 409, since[0]!, { problems: since });
    }
    configChanged('wizard', 'admin');
    setupChanged();
    json(ctx, 200, { ok: true, restartNeeded: true, says: 'Setup is done. OpenArena restarts its core to open the event log for this event.' });
  });

  on('POST', '/api/event/settings', async (ctx) => {
    if (noEventOpen(ctx) || !needAdmin(ctx)) return;
    const patch = (ctx.body.settings ?? {}) as Partial<StoredEvent>;
    if (typeof patch !== 'object' || patch === null) return refuse(ctx, 400, 'Send the settings to save.');
    const current = deps.events.event ?? blankEvent();
    const next: StoredEvent = { ...current };
    for (const k of EVENT_FIELDS) if (k in patch) (next as unknown as Record<string, unknown>)[k] = (patch as Record<string, unknown>)[k];
    for (const k of Object.keys(patch)) {
      if (!(EVENT_FIELDS as readonly string[]).includes(k)) return refuse(ctx, 400, k === 'robotControl' ? 'Robot control is set on the Settings page, behind its own checks.' : `OpenArena does not know the setting "${k}".`);
    }
    // A page sends what each field was when it was typed over. A field that another desk changed since is not overwritten unseen.
    const from = (ctx.body.from ?? {}) as Record<string, unknown>;
    const now = current as unknown as Record<string, unknown>;
    const changed = EVENT_FIELDS.filter((k) => k in patch && Object.hasOwn(from, k) && !sameValue(from[k], now[k]) && !sameValue((patch as Record<string, unknown>)[k], now[k]));
    if (changed.length > 0) {
      const list = changed.map((k) => `${FIELD_NAMES[k]}${SHOWN.includes(k) ? `, now ${now[k] ? `"${String(now[k])}"` : 'empty'}` : ''}`);
      return refuse(ctx, 409, `Another desk changed this meanwhile: ${list.join('; ')}. Yours is not saved. Look at it, then save again to use yours.`, { code: 'settingsChanged', event: current });
    }
    if (next.fieldSystemMode !== null && next.fieldSystemMode !== 'linked' && next.fieldSystemMode !== 'allInOne') return refuse(ctx, 400, 'The field system mode is linked or all-in-one.');
    if (typeof next.official !== 'boolean') return refuse(ctx, 400, 'Official is yes or no.');
    if (next.groundworkCredit !== undefined && typeof next.groundworkCredit !== 'boolean') return refuse(ctx, 400, 'The credit on screens is on or off.');
    if (next.eventTheme !== undefined && next.eventTheme !== 'iris' && next.eventTheme !== 'graphite') return refuse(ctx, 400, 'The event theme is Iris or Graphite.');
    if (next.pitList !== undefined && typeof next.pitList !== 'boolean') return refuse(ctx, 400, 'The pit list is on or off.');
    if (next.resultSec !== undefined && !RESULT_SECS.includes(next.resultSec)) return refuse(ctx, 400, 'Choose how long a result stays from the list.');
    if (next.screenLeadSec != null && !LEAD_SECS.includes(next.screenLeadSec)) return refuse(ctx, 400, 'Choose when a loaded match shows from the list.');
    if (next.shelterPlace != null && (typeof next.shelterPlace !== 'string' || next.shelterPlace.length > SHELTER_PLACE_MAX || /[\r\n]/.test(next.shelterPlace))) return refuse(ctx, 400, `The shelter place is one line of at most ${SHELTER_PLACE_MAX} characters.`);
    if (next.official && next.fieldSystemMode === 'allInOne') return refuse(ctx, 400, says('mode.officialLinkedOnly'));
    if (next.programId && !profileFor(next.programId)) return refuse(ctx, 400, 'Choose a program from the list.');
    if (next.seasonPackId && !packChoices().some((p) => p.packId === next.seasonPackId && p.programId === next.programId)) return refuse(ctx, 400, 'Choose a season pack for this program.');
    // Backups are named by event key, so two events with one key would overwrite each other's backup.
    if (next.eventKey && next.eventKey !== current.eventKey && deps.eventsLib.keyTakenByOther(next.eventKey)) return refuse(ctx, 409, LIBRARY_SAYS.keyTaken(next.eventKey));
    if (current.wizardCompletedAt) {
      if (next.eventKey !== current.eventKey) return refuse(ctx, 400, says('setup.eventKeyLocked'));
      if (next.programId !== current.programId) return refuse(ctx, 400, 'The program cannot change after the wizard, because the event log is written for it.');
      if (next.fieldSystemMode !== current.fieldSystemMode || next.fieldSystemSource !== current.fieldSystemSource) return refuse(ctx, 400, says('setup.modeUseSwitch'));
      const problems = eventSettingsProblems(next);
      if (problems.length > 0) return refuse(ctx, 400, problems[0]!, { problems });
    }
    // The level and the season set what every match is worth, so they lock with the points.
    if (current.wizardCompletedAt && (next.eventTier !== current.eventTier || next.seasonPackId !== current.seasonPackId)) {
      const lock = settingLock({ lock: 'scoring' }, deps.state());
      if (!lock.open) return refuse(ctx, 409, `${next.eventTier !== current.eventTier ? 'EVENT LEVEL' : 'SEASON'}: ${lock.says}`);
    }
    // The same lock as on the Event page, so this older way in cannot change the count of a selection that runs.
    if (current.wizardCompletedAt && (next.allianceCount ?? null) !== (current.allianceCount ?? null)) {
      const lock = settingLock({ lock: 'selection' }, deps.state());
      if (!lock.open) return refuse(ctx, 409, `ALLIANCES: ${lock.says}`);
    }
    const locked = () => (current.wizardCompletedAt ? setupLocked(deps.state(), current, next) : null);
    const why = locked();
    if (why) return refuse(ctx, 409, why);
    if (ctx.body.keepTimes !== true) {
      const times = datesSay(deps.state(), current, next);
      if (times) return refuse(ctx, 409, times, { ask: 'keepTimes' });
    }
    if (current.wizardCompletedAt && next.seasonPackId !== current.seasonPackId) {
      const { matches, scoring } = deps.state();
      // Its counts have the names of the old season.
      const open = Object.values(matches.byKey).find((r) => r.state === 'scoring' || r.state === 'underReview');
      if (open) return refuse(ctx, 409, `SEASON: finish or discard ${matchName(open.match)} first.`);
      if (ctx.body.newSeason !== true && Object.values(scoring.results).some(Boolean)) {
        return refuse(ctx, 409, 'Practice matches already have scores. The saved scores, the teams, and the names of the crew stay. The points go back to the values of the new season, and the crew gets the values of the new season on its tablets. Save again to change the season.', { ask: 'newSeason' });
      }
    }
    const engineProblems = deps.settingsProblems(next);
    if (engineProblems.length > 0) return refuse(ctx, 400, engineProblems[0]!, { problems: engineProblems });
    const follow = deps.watchRules();
    const since = await deps.events.saveEvent(next, () => {
      const now = locked();
      return now ? [now] : deps.settingsProblems(next);
    });
    if (since.length > 0) return refuse(ctx, 409, since[0]!, { problems: since });
    configChanged('event', 'admin');
    setupChanged();
    follow('admin');
    json(ctx, 200, { ok: true, event: next });
  });

  on('POST', '/api/event/mode', async (ctx) => {
    if (noEventOpen(ctx) || !needAdmin(ctx)) return;
    const event = deps.events.event;
    if (!event?.wizardCompletedAt) return refuse(ctx, 409, 'Finish the first-run wizard first. It sets the mode.');
    const target = ctx.body.mode as FieldMode;
    if (target !== 'linked' && target !== 'allInOne') return refuse(ctx, 400, 'Choose linked or all-in-one.');
    const fieldSystem = target === 'linked' ? str(ctx.body.fieldSystem, 40) || null : null;
    if (fieldSystem && !profileFor(event.programId)?.fieldSystems.some((f) => f.source === fieldSystem)) return refuse(ctx, 400, 'Choose a field system this program lists.');
    const reason = str(ctx.body.reason, 400);
    const refusal = modeSwitchRefusal(deps.state(), event, target, fieldSystem, reason);
    if (refusal) return refuse(ctx, 409, refusal);
    if (!(await stepUp(ctx))) return;
    const state = deps.state();
    const lastPosted = [...state.matches.order].reverse().find((k) => state.matches.byKey[k]?.state === 'posted') ?? null;
    // The file changes only once the log has the switch, so a refusal of either changes nothing.
    const next: StoredEvent = { ...event, fieldSystemMode: target, fieldSystemSource: fieldSystem };
    const [since] = await deps.events.saveMode(next, async () => {
      const found = modeSwitchRefusal(deps.state(), event, target, fieldSystem, reason);
      if (found) return [found];
      write('event.mode.set', { fieldMode: target, previous: event.fieldSystemMode, ...(fieldSystem ? { fieldSystem } : {}), official: event.official, reason }, 'public', 'admin');
      write('desk.mode.changed', { byRole: 'admin', afterMatch: lastPosted }, 'private', 'admin');
      await deps.saved();
      return [];
    });
    if (since) return refuse(ctx, 409, since);
    setupChanged();
    json(ctx, 200, { ok: true, event: next });
  });

  const teamRule = () => {
    const profile = profileFor(deps.events.event?.programId ?? '');
    return profile ? { pattern: profile.teamNumber.pattern, rule: profile.teamNumber.rule, max: profile.teamNumber.max, programId: profile.programId } : null;
  };

  /** Null after refusing a list that frees a locked pit, or any pit with `askPits`, without a yes. Otherwise what to add to the answer about freed pits. */
  const pitsAfter = (ctx: Ctx, teams: Team[]): Record<string, unknown> | null => {
    const { freed, refusal, says: text } = pitsFreedBy(deps.state().pits, teams.map((t) => t.number), ctx.body.askPits === true);
    if (refusal && ctx.body.allowLosing !== true) {
      refuse(ctx, refusal.status, refusal.says, { problems: refusal.problems, code: refusal.code });
      return null;
    }
    return freed.length > 0 ? { says: text, pitsFreed: freed } : {};
  };

  /** Saves a checked list, unless a match or a pit changed meanwhile so that it no longer may be. Null after that refusal; otherwise as pitsAfter. */
  const saveTeams = async (ctx: Ctx, teams: Team[]): Promise<Record<string, unknown> | null> => {
    let refused = false;
    let logged = false;
    let pits: Record<string, unknown> | null = null;
    // Logged in the same moment as it is checked, so no match and no pit can come between.
    const problems = await deps.events.saveTeams(
      teams,
      async () => {
        const list = deps.teamListProblems(teams);
        if (list.length > 0) return list;
        pits = pitsAfter(ctx, teams);
        refused = pits === null;
        if (refused) return [''];
        logged = deps.logTeams(teams);
        if (logged) await deps.saved();
        return [];
      },
      () => logged,
    );
    if (!refused && problems.length > 0) refuse(ctx, 409, problems[0]!, { problems });
    return problems.length > 0 ? null : pits;
  };

  /** With a pit layout, imported pits are places on it. Says what became of them. */
  const placeImported = (teams: readonly Team[]): string => {
    const { pits, schedule } = deps.state();
    const out = new Set(withdrawnTeams(schedule.edits));
    const typed = teams.filter((t) => t.pitLocation && !out.has(t.number)).map((t) => ({ team: t.number, pit: t.pitLocation }));
    if (pits.areas.length === 0 || typed.length === 0) return '';
    const r = placeTyped(pits, typed);
    if (r.placed.length > 0) write('desk.pits.set', { action: 'place', areas: r.pits.areas, placements: r.pits.placements, seed: r.pits.seed, teams: r.placed, byRole: 'admin' }, 'private', 'admin');
    return typedPitWords(r);
  };

  on('POST', '/api/teams/import', async (ctx) => {
    if (noEventOpen(ctx) || !needAdmin(ctx)) return;
    const rule = teamRule();
    if (!rule) return refuse(ctx, 409, 'Choose the program first, so OpenArena knows the team number rule.');
    const r = parseTeamsCsv(str(ctx.body.csv, MAX_BODY), rule.programId, rule.pattern, rule.rule, rule.max, deps.events.teams.map((t) => t.number));
    if (r.problems.length > 0) return refuse(ctx, 400, r.problems[0]!, { problems: r.problems, teams: r.teams });
    if (ctx.body.replace === true && typeof ctx.body.version === 'string' && ctx.body.version !== deps.events.teamsVersion && !deps.events.sameTeams(r.teams)) return refuse(ctx, 409, 'Another desk changed the team list after you opened this. Look at the list, then import again.', { code: 'teamsChanged', version: deps.events.teamsVersion });
    const merged = ctx.body.replace === true ? r.teams : mergeTeams(deps.events.teams, r.teams, r.columns);
    const listProblems = deps.teamListProblems(merged);
    if (listProblems.length > 0) return refuse(ctx, 409, listProblems[0]!, { problems: listProblems });
    if (!pitsAfter(ctx, merged)) return;
    const pits = await saveTeams(ctx, merged);
    if (!pits) return;
    configChanged('teams', 'admin');
    setupChanged();
    const text = `${(pits.says as string | undefined) ?? ''}${placeImported(r.teams)}`.trim();
    json(ctx, 200, { ok: true, teams: deps.events.teams, imported: r.teams.length, ...pits, ...(text ? { says: text } : {}) });
  });

  on('POST', '/api/teams/save', async (ctx) => {
    if (noEventOpen(ctx) || !needAdmin(ctx)) return;
    const rule = teamRule();
    if (!rule) return refuse(ctx, 409, 'Choose the program first, so OpenArena knows the team number rule.');
    if (!Array.isArray(ctx.body.teams)) return refuse(ctx, 400, 'Send the team list.');
    const teams = (ctx.body.teams as Array<Partial<Team>>).map((t) => cleanTeam(t, rule.programId));
    // A page sends the version of the list it started from. The same list again, after a lost answer, changes nothing and goes through.
    if (typeof ctx.body.version === 'string' && ctx.body.version !== deps.events.teamsVersion && !deps.events.sameTeams(teams)) return refuse(ctx, 409, says('teams.changed'), { code: 'teamsChanged' });
    const problems = teams.flatMap((t) => teamProblems(t, rule.pattern, rule.rule).map((p) => (p === rule.rule ? `"${t.number}": ${p}` : p)));
    const listed = deps.events.teams.map((t) => t.number);
    problems.push(...teams.flatMap((t) => numberTooHigh(t.number, rule.max, listed)));
    const dup = duplicateNumbers(teams);
    if (dup.length > 0) problems.push(`Team ${dup.join(', ')} appear${dup.length > 1 ? '' : 's'} more than once.`);
    problems.push(...deps.teamListProblems(teams));
    if (problems.length > 0) return refuse(ctx, 400, problems[0]!, { problems });
    if (!pitsAfter(ctx, teams)) return;
    const pits = await saveTeams(ctx, teams);
    if (!pits) return;
    configChanged('teams', 'admin');
    setupChanged();
    json(ctx, 200, { ok: true, teams: deps.events.teams, version: deps.events.teamsVersion, ...pits });
  });

  // Opening, making, and closing an event restart the core.
  on('GET', '/api/events', (ctx) => {
    if (!needDesk(ctx)) return;
    json(ctx, 200, { ok: true, events: deps.eventsLib.list(), library: deps.eventsLib.info() });
  });

  /** The admin; or, before any admin code is set, this computer (the first event sets the code). */
  const needEventAdmin = (ctx: Ctx): boolean => {
    const firstRun = ctx.loopback && (!deps.deskTrust.windowRequired || ctx.deskTrusted) && !deps.access.hasCode();
    return firstRun || needAdmin(ctx);
  };
  const byRoleOf = (ctx: Ctx) => (ctx.session?.roles.includes('admin') ? 'admin' : 'loopback');

  const switchRoute =
    (kind: SwitchTarget['kind']): Handler =>
    async (ctx) => {
      if (!needEventAdmin(ctx)) return;
      let next: SwitchTarget;
      if (kind === 'open') {
        if (typeof ctx.body.id !== 'string' || ctx.body.id.length === 0) return refuse(ctx, 400, 'Choose an event to open.');
        next = { kind: 'open', id: ctx.body.id };
      } else next = { kind };
      const r = await deps.eventsLib.switchTo(next, byRoleOf(ctx), ctx.token);
      if (!r.ok) return refuse(ctx, r.status, r.says);
      json(ctx, 200, r);
    };
  on('POST', '/api/events/new', switchRoute('new'));
  on('POST', '/api/events/open', switchRoute('open'));
  on('POST', '/api/events/close', switchRoute('home'));

  // For a browser on this computer. The OpenArena window restarts the core through its own bridge, except with
  // `restore: true`, the restore button: no other restart or close runs a prepared restore.
  on('POST', '/api/core/restart', (ctx) => {
    if (!needEventAdmin(ctx)) return;
    if (!deps.restart) return refuse(ctx, 409, says('core.restartNotHere'));
    const restore = ctx.body.restore === true;
    if (restore && !deps.restoreReady()) return refuse(ctx, 409, BACKUP_SAYS.noneStaged);
    if (deps.eventsLib.calledOff()) return refuse(ctx, 409, says('events.switchCalledOff'));
    if (deps.state().alerts.emergency && restore) return refuse(ctx, 409, LIBRARY_SAYS.emergency);
    // The core may not start again on a log it cannot write, and Stop All goes with it.
    if (deps.unsaved() > 0) return refuse(ctx, 409, says(deps.unsavedKept() ? 'log.restartWaits' : 'log.restartLoses'));
    // A chosen event has already stopped the robots and ended any running match.
    const { byKey } = deps.state().matches;
    if (!deps.eventsLib.info().restartPending && Object.values(byKey).some((m) => robotsMayRun(m.state))) return refuse(ctx, 409, says('core.restartMatch'));
    json(ctx, 200, { ok: true, startedAt: deps.startedAt });
    deps.restart(restore);
  });

  // Changes nothing. The desktop app asks this with the page's own sign-in before an admin's update starts, or before
  // it changes how OpenArena updates (settings: true), which a match does not hold.
  on('POST', '/api/update/check', (ctx) => {
    if (!needEventAdmin(ctx)) return;
    const refusal = ctx.body.settings === true ? null : updateRefusal(deps.updateHold(), true);
    if (refusal) return refuse(ctx, 409, refusal);
    json(ctx, 200, { ok: true });
  });

  on('GET', '/api/events/details', async (ctx) => {
    if (!needEventAdmin(ctx)) return;
    const details = await deps.eventsLib.deleteDetails(ctx.url.searchParams.get('id') ?? '');
    if (!details) return refuse(ctx, 404, LIBRARY_SAYS.unknown);
    json(ctx, 200, { ok: true, details });
  });

  // As strong as a restore: the admin's session, a yes, and the admin code typed again.
  on('POST', '/api/events/delete', async (ctx) => {
    if (!needEventAdmin(ctx)) return;
    const { pinnedSays } = deps.eventsLib.info();
    if (pinnedSays) return refuse(ctx, 409, pinnedSays);
    if (typeof ctx.body.id !== 'string' || ctx.body.id.length === 0) return refuse(ctx, 400, 'Choose an event to delete.');
    if (ctx.body.confirm !== true) return refuse(ctx, 400, LIBRARY_SAYS.deleteConfirm);
    if (!deps.access.hasCode()) return refuse(ctx, 409, says('access.adminCodeFirst'));
    if (!(await stepUp(ctx))) return;
    const r = await deps.eventsLib.deleteEvent(ctx.body.id, byRoleOf(ctx));
    if (!r.ok) return refuse(ctx, r.status, r.says);
    json(ctx, 200, r);
  });
}
