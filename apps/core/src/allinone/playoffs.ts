/**
 * Alliance selection and playoffs in all-in-one mode. Every command checks
 * the role and the event, then writes to the log; the domain folds
 * (packages/domain/src/allinone/playoffs.ts) decide what the log means.
 *
 * Safety: nothing here is a precondition for Stop All, Emergency, or any
 * stop. Playoff matches use the ordinary match commands and the same keys;
 * the bracket moves only on a committed result.
 */

import { canonicalize, formatAt, type AnyEnvelope, type EnvelopeInput, type MatchOutcome } from '@openarena/event-log';
import {
  PLAYOFF_SAYS,
  allianceCountChoices,
  allianceCountNow,
  allianceMembers,
  answerProblem,
  alliancesLeft,
  bracketView,
  correctionInTheWay,
  emptyPlayoffs,
  matchName,
  newPlayoffStart,
  clockStands,
  nextClock,
  playoffBreaks,
  notBackupSays,
  notSeededSays,
  playoffStarts,
  playoffTeamCount,
  playoffWinner,
  playoffWrites,
  rollCallView,
  runView,
  says,
  selectionCanFinish,
  selectionPack,
  selectionRules,
  selectionSeeds,
  selectionSettings,
  selectionView,
  seriesTitle,
  shapeFromProfile,
  takingPartProblem,
  unpostedMatches,
  wasStarted,
  type MatchRecord,
  type MatchResult,
  type OpenArenaState,
  type PlayoffPace,
  type PlayoffWrite,
  type PlayoffsSlice,
  type Role,
} from '@openarena/domain';
import { matchLengthSec, type SeasonPack } from '@openarena/schemas';
import { plannedPace, plannedPlayoffStart } from './day.js';
import { byOf, type Actor, type CommandResult, type Engine } from './engine.js';
import { SelectionDesk } from './selection-desk.js';

export interface PlayoffsDeps {
  append: (input: EnvelopeInput) => AnyEnvelope;
  state: () => OpenArenaState;
  now: () => Date;
  /** Resolves once all that is logged is on the disk; rejects when the disk refused it. */
  saved?: () => Promise<void>;
}

const refuse = (text: string, status = 409, problems?: string[]): CommandResult<never> => ({ ok: false, status, says: text, ...(problems ? { problems } : {}) });
const BUSY = new Set(['loaded', 'running', 'scoring', 'underReview', 'aborted']);
const DONE = new Set(['committed', 'posted']);

export class Playoffs {
  constructor(
    private readonly d: PlayoffsDeps,
    private readonly e: Engine,
  ) {
    this.desk = new SelectionDesk({ state: d.state, now: d.now, pack: () => e.pack(), gate: (a) => this.#gate(a), write: (a, type, data) => this.#write(a, type, data), updated: (a) => this.#updated(a) });
  }

  /** The presses of roll call and of a selection that runs step by step. */
  readonly desk: SelectionDesk;

  /** The season with this event's alliance size and a bracket for every number of alliances. */
  #season(): SeasonPack {
    const pack = this.e.pack()!;
    const { run } = this.#slice.selection;
    return selectionPack(pack, { size: run?.size ?? selectionSettings(this.d.state(), pack).size });
  }

  get #slice(): PlayoffsSlice {
    return this.d.state().playoffs ?? emptyPlayoffs();
  }

  /** Writes one event, by the role that asked: the desk, or the Official (a head referee's commit moves the bracket as the Official). */
  #write(actor: Actor, type: string, data: object, matchKey?: string): AnyEnvelope {
    return this.d.append({
      program: this.e.program(),
      eventKey: this.e.eventKey(),
      source: 'openarena',
      confidence: 'authoritative',
      visibility: 'public',
      type,
      data: data as Record<string, unknown>,
      by: byOf(actor, ['desk', 'official']),
      ...(matchKey ? { matchKey } : {}),
    });
  }

  /** Refusal for anyone but the desk or an Official, or for an event without alliances in all-in-one mode. */
  #gate(actor: Actor): CommandResult<never> | null {
    if (!actor.roles.some((r: Role) => r === 'desk' || r === 'official')) return refuse(says('auth.needRole'), 403);
    if (!this.e.settings()) return refuse(says('aio.eventNotSetUp'));
    if (!this.e.pack()) return refuse(says('aio.packMissing'));
    const mode = this.d.state().mode.fieldMode;
    if (mode === 'linked') return refuse(`${PLAYOFF_SAYS.linked} ${PLAYOFF_SAYS.linkedTodo}`);
    if (mode !== 'allInOne') return refuse(says('aio.notAllInOne'));
    if (this.e.profile()?.shape.kind !== 'alliance' || !this.e.pack()!.alliances) return refuse(PLAYOFF_SAYS.noAlliances);
    return null;
  }

  #updated(actor: Actor): AnyEnvelope {
    const view = selectionView(this.#slice)!;
    return this.#write(actor, 'alliances.selection.updated', {
      alliances: view.alliances.map((a) => ({ alliance: a.alliance, teams: a.lineup })),
      available: view.available,
      onClock: view.onClock?.alliance ?? null,
    });
  }

  startSelection(actor: Actor, input: { allianceCount?: unknown; formatId?: unknown; confirmOpenMatches?: unknown; restart?: unknown; cancelFun?: unknown }): CommandResult {
    const gate = this.#gate(actor);
    if (gate) return gate;
    const slice = this.#slice;
    if (slice.bracket.published) return refuse(PLAYOFF_SAYS.locked);
    const restarting = slice.selection.status !== 'none';
    if (restarting && input.restart !== true) return refuse(PLAYOFF_SAYS.alreadyStarted);
    const cancel = input.cancelFun === true;
    const fun = this.e.funInTheWay(cancel)?.match;
    if (fun) return refuse(`${matchName(fun)} is still on ${this.e.fieldLabel(fun.fieldId)}. End it, then discard it first.`);
    // The captains are public at once, so every ranked result is posted first.
    const waiting = [...unpostedMatches(this.d.state())].map((k) => this.d.state().matches.byKey[k]!.match).find((m) => m.level === 'qualification');
    if (waiting) return refuse(PLAYOFF_SAYS.unposted(matchName(waiting)));
    // Rankings an earlier failed write left behind would seat the wrong captains.
    const caughtUp = this.e.catchUpRankings();
    const state = this.d.state();
    const standings = state.rankings.standings;
    if (!standings || !standings.asOfMatch || standings.rows.length === 0) return refuse(PLAYOFF_SAYS.noRankings);
    const set = selectionSettings(state, this.e.pack()!);
    const pack = selectionPack(this.e.pack()!, set);
    const rules = pack.alliances!;
    // A withdrawn team, or one with no counted match, is never seated as a captain or offered as a pick.
    const seedOrder = selectionSeeds(state);
    // Every team that played counts toward the bracket size; only the teams taking part fill the alliances.
    const teams = playoffTeamCount(state);
    const out = slice.selection.run ? selectionView(slice)!.out : (slice.notPlaying ?? []);
    const present = seedOrder.filter((t) => !out.includes(t)).length;
    const choices = allianceCountChoices(pack, teams, present);
    const own = allianceCountNow(state, this.e.pack()!);
    const count = typeof input.allianceCount === 'number' ? input.allianceCount : own.count;
    // A selection of an earlier version may start over with its own count, because the setting is locked while it runs.
    const earlier = restarting && !slice.selection.run;
    if (own.set && count !== own.count && !earlier) return refuse(PLAYOFF_SAYS.countIsSet(own.count));
    if (own.problem && (!own.set || count === own.count)) return refuse(own.problem.join(' '));
    const choice = count === own.count ? own : choices.find((c) => c.count === count);
    if (!choice) {
      if (pack.playoffFormats.some((f) => f.alliances === count)) return refuse(`${PLAYOFF_SAYS.tooFew(Math.min(present, teams), count)} ${PLAYOFF_SAYS.tooFewTodo}`);
      return refuse(PLAYOFF_SAYS.noFormat(count));
    }
    const formatId = typeof input.formatId === 'string' && input.formatId ? input.formatId : (choice.formats.find((f) => f.id === own.formatId) ?? choice.formats[0]!).id;
    if (!choice.formats.some((f) => f.id === formatId)) return refuse(PLAYOFF_SAYS.noFormat(count));
    const open = state.matches.order.map((k) => state.matches.byKey[k]!).filter((r) => r.match.level === 'qualification' && !DONE.has(r.state));
    if (open.length > 0 && input.confirmOpenMatches !== true) {
      const asOf = state.matches.byKey[standings.asOfMatch];
      return refuse(`${PLAYOFF_SAYS.openMatches(open.length)} ${PLAYOFF_SAYS.openMatchesTodo(asOf ? matchName(asOf.match) : standings.asOfMatch)}`);
    }
    // Every team has a person at the field, or the desk marked it as left. The last gate, so a refusal before it says what else is wrong.
    const missing = rollCallView(state).missing.filter((t) => !out.includes(t));
    if (missing.length > 0) return refuse(PLAYOFF_SAYS.rollCallOpen(missing), 409, missing);
    const run = { size: set.size, playing: this.e.pack()!.alliances!.playing ?? this.e.pack()!.alliances!.size, count, down: set.down, skippedCaptains: set.skippedCaptains, absent: seedOrder.filter((t) => out.includes(t)) };
    const at = this.d.now().toISOString();
    const first = nextClock(runView(seedOrder, { ...run, steps: [], clock: { mode: 'off', leftMs: 0, ofMs: 0, at }, invite: null, rev: 0 }), set, at);
    const clock = state.alerts.emergency ? clockStands(first, at) : first;
    this.e.clearFuns(actor, cancel);
    const ev = this.#write(actor, 'alliances.selection.started', {
      run: { ...run, clock },
      allianceCount: count,
      picksPerAlliance: rules.picksPerAlliance,
      rules: 'serpentine',
      formatId,
      seedOrder,
      asOfMatch: standings.asOfMatch,
      captainPromotion: rules.captainPromotion,
      declinedCannotBePicked: rules.declinedCannotBePicked,
      backups: rules.backups,
      ...(rules.incompleteAlliances ? { incompleteAlliances: true } : {}),
    });
    return { ok: true, events: [...caughtUp, ev], says: restarting ? PLAYOFF_SAYS.restarted(count) : PLAYOFF_SAYS.started(count) };
  }

  answer(actor: Actor, input: { alliance?: unknown; team?: unknown; response?: unknown }): CommandResult {
    const gate = this.#gate(actor);
    if (gate) return gate;
    const slice = this.#slice;
    if (slice.bracket.published) return refuse(PLAYOFF_SAYS.locked);
    if (slice.selection.status === 'none') return refuse(PLAYOFF_SAYS.notStarted);
    if (slice.selection.status === 'final') return refuse(PLAYOFF_SAYS.complete);
    const alliance = input.alliance;
    const team = typeof input.team === 'string' || typeof input.team === 'number' ? String(input.team).trim() : '';
    const response = input.response;
    if (typeof alliance !== 'number' || !Number.isInteger(alliance) || !team || (response !== 'accepted' && response !== 'declined')) {
      return refuse('The answer names an alliance, a team, and accepted or declined.', 422);
    }
    if (slice.selection.run) return this.desk.answer(actor, { alliance, team, response });
    const view = selectionView(slice)!;
    const problem = answerProblem(view, selectionRules(slice), { alliance, team, response });
    if (problem) return refuse(problem === PLAYOFF_SAYS.notInRankings(team) ? notSeededSays(this.d.state(), team) : problem);
    const pickNumber = (view.alliances.find((a) => a.alliance === alliance)?.picks.length ?? 0) + 1;
    const events = [this.#write(actor, 'alliances.selection.pick', { alliance, team, pickNumber, response }), this.#updated(actor)];
    const text =
      response === 'accepted'
        ? PLAYOFF_SAYS.accepted(team, alliance)
        : [PLAYOFF_SAYS.declined(team, alliance), slice.selection.declinedCannotBePicked ? PLAYOFF_SAYS.declinedNote(team) : ''].filter(Boolean).join(' ');
    return { ok: true, events, says: text };
  }

  /** Marks a team not taking part in the playoffs, or taking part again. Its qualification results and rank stay. */
  setTakingPart(actor: Actor, input: { team?: unknown; takingPart?: unknown; confirm?: unknown }): CommandResult {
    const gate = this.#gate(actor);
    if (gate) return gate;
    const slice = this.#slice;
    const team = typeof input.team === 'string' || typeof input.team === 'number' ? String(input.team).trim() : '';
    const takingPart = input.takingPart;
    if (!team || typeof takingPart !== 'boolean') return refuse('Name a team, and whether it is taking part.', 422);
    if (slice.selection.run && slice.selection.status === 'open') return this.desk.takingPart(actor, team, takingPart);
    const problem = takingPartProblem(slice, team, takingPart);
    if (problem) return refuse(problem === PLAYOFF_SAYS.notInRankings(team) ? notSeededSays(this.d.state(), team) : problem);
    // Before the start this is LEFT in the roll call, which needs its second press here too.
    if (slice.selection.status === 'none' && !takingPart) return this.desk.rollCall(actor, { team, state: 'left', confirm: input.confirm });
    const events = [this.#write(actor, 'alliances.selection.takingPart', { team, takingPart })];
    if (slice.selection.status === 'open') events.push(this.#updated(actor));
    return { ok: true, events, says: takingPart ? PLAYOFF_SAYS.back(team) : PLAYOFF_SAYS.out(team) };
  }

  /** `supersedes`: the step the page showed as the last one. A press that comes late never takes back the one before it. */
  undo(actor: Actor, input: { rev?: unknown; supersedes?: unknown } = {}): CommandResult {
    const gate = this.#gate(actor);
    if (gate) return gate;
    const slice = this.#slice;
    if (slice.bracket.published) return refuse(PLAYOFF_SAYS.locked);
    if (slice.selection.status === 'final' && slice.selection.finalEventId) {
      if (input.supersedes !== undefined && input.supersedes !== slice.selection.finalEventId) return refuse(PLAYOFF_SAYS.oldPress);
      return { ok: true, events: [this.#write(actor, 'alliances.selection.undone', { supersedes: slice.selection.finalEventId })], says: PLAYOFF_SAYS.undoneFinal };
    }
    if (slice.selection.run) return this.desk.undo(actor, input);
    const last = slice.selection.answers[slice.selection.answers.length - 1];
    if (slice.selection.status !== 'open' || !last) return refuse(PLAYOFF_SAYS.nothingToUndo);
    if (input.supersedes !== undefined && input.supersedes !== last.eventId) return refuse(PLAYOFF_SAYS.oldPress);
    const events = [this.#write(actor, 'alliances.selection.undone', { supersedes: last.eventId }), this.#updated(actor)];
    return { ok: true, events, says: PLAYOFF_SAYS.undone(last) };
  }

  finish(actor: Actor): CommandResult {
    const gate = this.#gate(actor);
    if (gate) return gate;
    const slice = this.#slice;
    if (slice.bracket.published) return refuse(PLAYOFF_SAYS.locked);
    if (slice.selection.status === 'none') return refuse(PLAYOFF_SAYS.notStarted);
    if (slice.selection.status === 'final') return refuse(PLAYOFF_SAYS.alreadyFinished);
    const view = selectionView(slice)!;
    if (!selectionCanFinish(view, selectionRules(slice))) {
      const alliance = view.onClock?.alliance ?? 1;
      return refuse(view.stuck ? `${PLAYOFF_SAYS.stuck(alliance)} ${PLAYOFF_SAYS.stuckTodo}` : PLAYOFF_SAYS.incomplete(alliance));
    }
    const pool = slice.selection.run ? view.available.filter((t) => !view.declined.includes(t)) : view.available;
    const ev = this.#write(actor, 'alliances.final', { alliances: view.alliances.map((a) => ({ alliance: a.alliance, teams: allianceMembers(a) })), backupPool: pool });
    return { ok: true, events: [ev], says: PLAYOFF_SAYS.finished };
  }

  publish(actor: Actor, input: { fieldId?: unknown }): CommandResult {
    const gate = this.#gate(actor);
    if (gate) return gate;
    const slice = this.#slice;
    if (slice.bracket.published) {
      // Publishing again brings a bracket that fell behind up to date (the writes are idempotent).
      const caught = this.afterResult(actor);
      caught.events.push(...this.retime(actor));
      return caught.events.length > 0 ? { ok: true, events: caught.events, says: caught.says || PLAYOFF_SAYS.bracketCaughtUp } : refuse(PLAYOFF_SAYS.locked);
    }
    if (slice.selection.status !== 'final') return refuse(PLAYOFF_SAYS.notFinished);
    if (this.d.state().ops.restoredAwaitingConfirm) return refuse(says('backup.restoredConfirm'));
    const settings = this.e.settings()!;
    const fieldId = typeof input.fieldId === 'string' && input.fieldId ? input.fieldId : settings.fields[0]?.fieldId;
    if (!fieldId || !settings.fields.some((f) => f.fieldId === fieldId)) return refuse(`Field "${String(input.fieldId ?? '')}" is not in the event settings.`, 422);
    const pack = this.#season();
    const format = pack.playoffFormats.find((f) => f.id === slice.selection.formatId && f.alliances === slice.selection.allianceCount);
    if (!format) return refuse(PLAYOFF_SAYS.noFormat(slice.selection.allianceCount));
    const series = format.matches
      .filter((m) => 'seed' in m.red && 'seed' in m.blue)
      .map((m) => ({ seriesId: m.id, sides: [{ id: 'red', alliance: (m.red as { seed: number }).seed }, { id: 'blue', alliance: (m.blue as { seed: number }).seed }] }));
    const events = [
      this.#write(actor, 'playoff.bracket.published', {
        format: format.id,
        series,
        label: format.label,
        kind: format.kind,
        tiesReplay: format.tiesReplay,
        ...(format.finals ? { finals: format.finals } : {}),
        allianceCount: format.alliances,
        matches: format.matches,
        fieldId,
        dqLosesForAlliance: pack.cardRules.playoffAppliesToAlliance,
      }),
    ];
    const writes = playoffWrites(this.d.state());
    for (const w of writes) if (w.kind === 'schedule') events.push(this.#schedule(actor, w));
    const first = writes.find((w) => w.kind === 'schedule');
    return { ok: true, events, says: PLAYOFF_SAYS.published(first ? seriesTitle(format, first.seriesId) : null) };
  }

  /** An FRC backup team takes a pick's place on one alliance for the rest of the playoffs. */
  callBackup(actor: Actor, input: { alliance?: unknown; replaced?: unknown; backup?: unknown }): CommandResult {
    const gate = this.#gate(actor);
    if (gate) return gate;
    const slice = this.#slice;
    if (!this.#season().alliances!.backups) return refuse(PLAYOFF_SAYS.noBackups);
    if (!slice.bracket.published) return refuse(PLAYOFF_SAYS.notFinished);
    const alliance = input.alliance;
    const replaced = typeof input.replaced === 'string' ? input.replaced : '';
    const backup = typeof input.backup === 'string' ? input.backup : '';
    if (typeof alliance !== 'number' || !replaced || !backup) return refuse('A backup names the alliance, the team it replaces, and the backup team.', 422);
    const view = selectionView(slice)!;
    const a = view.alliances.find((x) => x.alliance === alliance);
    if (!a) return refuse(`There is no alliance ${alliance}.`, 422);
    if (!alliancesLeft(bracketView(this.d.state())!).has(alliance)) return refuse(PLAYOFF_SAYS.backupOver(alliance));
    if (a.backup) return refuse(PLAYOFF_SAYS.backupTwice(alliance));
    if (!a.lineup.includes(replaced)) return refuse(PLAYOFF_SAYS.replacedNotOn(replaced, alliance));
    if (!view.available.includes(backup)) return refuse(view.alliances.some((x) => x.lineup.includes(backup) || x.backup === backup) ? PLAYOFF_SAYS.backupNotFree(backup) : notBackupSays(this.d.state(), backup));
    // A team that said no cannot come in as a backup either (FRC T606).
    if (slice.selection.run && view.declined.includes(backup)) return refuse(PLAYOFF_SAYS.declinedBefore(backup));
    const state = this.d.state();
    const mine = Object.entries(slice.bracket.matchSeries).filter(([, s]) => s.red === alliance || s.blue === alliance).map(([k]) => k);
    // No backup plays in the first match of an alliance (FRC T608). A replay of it may need one.
    if (!mine.some((k) => state.matches.byKey[k] && wasStarted(state.matches.byKey[k]!))) return refuse(PLAYOFF_SAYS.backupFirst(alliance));
    if (mine.some((k) => BUSY.has(state.matches.byKey[k]?.state ?? ''))) return refuse(PLAYOFF_SAYS.backupBusy(alliance));
    const lineups = view.alliances.map((x) => ({ alliance: x.alliance, teams: x.alliance === alliance ? x.lineup.map((t) => (t === replaced ? backup : t)) : x.lineup }));
    const events = [this.#write(actor, 'alliances.final', { alliances: lineups, backup: { alliance, replaced, backup } })];
    // This alliance's matches not yet played take the new lineup, under the same key.
    for (const k of mine) {
      const record = this.d.state().matches.byKey[k];
      if (!record || (record.state !== 'scheduled' && record.state !== 'replayPending')) continue;
      // The line above put the backup in its place there (withNewLineup).
      events.push(this.#reschedule(actor, record, {}));
    }
    return { ok: true, events, says: PLAYOFF_SAYS.backupDone(backup, replaced, alliance) };
  }

  /** Who of an alliance plays its next matches, in station order. The others sit out and stay on the alliance. `saw`: who played when the page asked, so no desk undoes the change of another one unseen. */
  setLineup(actor: Actor, input: { alliance?: unknown; teams?: unknown; saw?: unknown }): CommandResult {
    const gate = this.#gate(actor);
    if (gate) return gate;
    const slice = this.#slice;
    if (!slice.selection.run || slice.selection.status !== 'final') return refuse(PLAYOFF_SAYS.notFinished);
    // Until then selection can be opened again, and the lineup would name teams of another alliance.
    if (!slice.bracket.published) return refuse(PLAYOFF_SAYS.lineupLater);
    const { alliance } = input;
    const teams = Array.isArray(input.teams) ? input.teams.map(String) : [];
    if (typeof alliance !== 'number') return refuse('A lineup names the alliance and its teams.', 422);
    const problem = this.desk.lineupProblem(alliance, teams);
    if (problem) return refuse(problem);
    const plays = this.#sides(alliance, alliance)[0]!.teams.join();
    if (Array.isArray(input.saw) && input.saw.join() !== plays && teams.join() !== plays) return refuse(PLAYOFF_SAYS.oldPress);
    const mine = Object.entries(slice.bracket.matchSeries).filter(([, s]) => s.red === alliance || s.blue === alliance).map(([k]) => k);
    const record = (k: string) => this.d.state().matches.byKey[k];
    if (mine.some((k) => BUSY.has(record(k)?.state ?? ''))) return refuse(PLAYOFF_SAYS.lineupBusy(alliance));
    const events = [this.#write(actor, 'alliances.lineup.set', { alliance, teams })];
    // A replay after a field fault keeps its teams (FRC T614, FTC C301), and so does a match that was stopped and unloaded.
    const waiting = mine.map(record).filter((r) => r?.state === 'scheduled' && !wasStarted(r));
    for (const r of waiting) {
      const s = slice.bracket.matchSeries[r!.match.matchKey]!;
      events.push(this.#reschedule(actor, r!, { sides: this.#sides(s.red, s.blue) }));
    }
    const members = allianceMembers(selectionView(this.#slice)!.alliances.find((a) => a.alliance === alliance)!);
    const replay = mine.map(record).some((r) => r && (r.state === 'replayPending' || (r.state === 'scheduled' && wasStarted(r)))) ? ` ${PLAYOFF_SAYS.lineupReplay}` : '';
    return { ok: true, events, says: `${PLAYOFF_SAYS.lineupSet(alliance, teams, members.filter((t) => !teams.includes(t)))}${replay}` };
  }

  /** After a commit or a correction: advance the bracket and schedule what is now known. One line says what moved. */
  afterResult(actor: Actor): { events: AnyEnvelope[]; says: string } {
    const before = bracketView(this.d.state());
    const format = this.#slice.bracket.format;
    const writes = playoffWrites(this.d.state());
    if (!format || writes.length === 0) return { events: [], says: '' };
    const events: AnyEnvelope[] = [];
    const lines: string[] = [];
    const next: string[] = [];
    const changed: string[] = [];
    for (const w of writes) {
      if (w.kind === 'advance') {
        events.push(this.#write(actor, 'playoff.bracket.advanced', { seriesId: w.seriesId, winner: w.winner, loser: w.loser, matchKey: w.matchKey }, w.matchKey));
        lines.push(PLAYOFF_SAYS.advanced(w.winner, seriesTitle(format, w.seriesId)));
      } else if (w.kind === 'drop') {
        const name = matchName(this.d.state().matches.byKey[w.matchKey]!.match);
        events.push(this.#write(actor, 'playoff.match.dropped', { matchKey: w.matchKey, seriesId: w.seriesId }, w.matchKey));
        lines.push(w.undecided ? PLAYOFF_SAYS.offUntilDecided(name) : PLAYOFF_SAYS.offSchedule(name));
      } else if (this.d.state().matches.byKey[w.matchKey]) {
        events.push(this.#schedule(actor, w));
        changed.push(seriesTitle(format, w.seriesId));
      } else {
        events.push(this.#schedule(actor, w));
        if (w.number > 1) lines.push(PLAYOFF_SAYS.tieReplay(seriesTitle(format, w.seriesId)));
        else next.push(seriesTitle(format, w.seriesId));
      }
    }
    if (changed.length > 0) lines.push(PLAYOFF_SAYS.otherAlliances(changed));
    if (next.length > 0) lines.push(PLAYOFF_SAYS.scheduledNext(next));
    const after = bracketView(this.d.state());
    if (after?.champion != null && before?.champion == null) lines.push(PLAYOFF_SAYS.champion(after.champion));
    return { events, says: lines.join(' ') };
  }

  /**
   * Moves the waiting bracket matches that can no longer start when planned:
   * an earlier match started late, or a result put more matches on the field.
   * Waits while a result is not posted, so a new time never gives it away.
   * After the desk changed a break or the rest, matches also move earlier.
   */
  retime(actor: Actor): AnyEnvelope[] {
    const state = this.d.state();
    const { published, matchSeries } = this.#slice.bracket;
    if (!published || state.mode.fieldMode !== 'allInOne' || !this.e.pack() || !this.e.settings()) return [];
    if ([...unpostedMatches(state)].some((k) => matchSeries[k])) return [];
    const events = Object.entries(playoffStarts(state, this.#pace(), this.d.now().getTime(), this.#paceBefore))
      .map(([k, at]) => ({ record: state.matches.byKey[k]!, at }))
      .filter(({ record, at }) => Date.parse(record.match.scheduledStart) !== at)
      .map(({ record, at }) => this.#reschedule(actor, record, { scheduledStart: formatAt(new Date(at)) }));
    const was = this.#paceBefore;
    this.#paceBefore = undefined;
    // Times the disk refused still have to follow.
    if (was && events.length > 0) this.d.saved?.().catch(() => (this.#paceBefore ??= was));
    return events;
  }

  /** The pace before the desk changed it, until the waiting matches have followed. */
  #paceBefore: PlayoffPace | undefined;

  /** Called before settings are saved. The answer is called after, and moves the waiting matches to the new pace. */
  watchPace(): (actor: Actor) => void {
    if (!this.#slice.bracket.published || !this.e.pack() || !this.e.settings()) return () => undefined;
    const was = this.#pace();
    return (actor) => {
      if (canonicalize(was) === canonicalize(this.#pace())) return;
      this.#paceBefore ??= was;
      this.retime(actor);
    };
  }

  /** Writes a waiting bracket match again, under the same key, with new sides or a new time. */
  #reschedule(actor: Actor, record: MatchRecord, change: Partial<Pick<MatchRecord['match'], 'sides' | 'scheduledStart'>>): AnyEnvelope {
    const m = record.match;
    const s = this.#slice.bracket.matchSeries[m.matchKey]!;
    return this.#write(
      actor,
      'match.scheduled',
      { matchKey: m.matchKey, level: m.level, number: m.number, ...(m.set !== undefined ? { set: m.set } : {}), fieldId: m.fieldId, scheduledStart: m.scheduledStart, sides: m.sides, ...change, seriesId: s.seriesId, alliances: { red: s.red, blue: s.blue } },
      m.matchKey,
    );
  }

  /** The field's cycle from the qualification schedule when a person set it, and the season's match length, reset, rest, and breaks. */
  #pace(): PlayoffPace {
    const pack = this.e.pack()!;
    const { drafts, latestDraftId } = this.d.state().schedule;
    const matchSec = matchLengthSec(pack);
    const planned = plannedPace(this.e);
    const request = latestDraftId ? drafts[latestDraftId]?.request : undefined;
    const cycleSec = (request?.fit?.cycleOffered ? undefined : request?.cycleTimeSec) ?? Math.max(matchSec + pack.fieldResetSec, 300);
    return { cycleMs: planned?.cycleMs ?? cycleSec * 1000, matchMs: matchSec * 1000, resetMs: pack.fieldResetSec * 1000, restMs: (pack.schedule.playoffMinTurnaroundMin ?? pack.schedule.minTurnaroundMin) * 60_000, breaksMs: planned?.breaksMs ?? playoffBreaks(this.#season().playoffFormats, this.#slice.bracket.format?.id) };
  }

  /**
   * What to say to a correction that changes who won a playoff match: a
   * refusal while a later match that depends on it is loaded or has started,
   * else the question to confirm. Null when the winner stays.
   */
  correctionProblem(matchKey: string, next: { result?: { winner: string | null; tie: boolean }; outcome?: MatchOutcome; dq: Record<string, string[]> }): { refuse: string } | { confirm: string } | null {
    const slice = this.#slice;
    if (!slice.bracket.matchSeries[matchKey] || !slice.bracket.format) return null;
    const state = this.d.state();
    const before = state.scoring.results[matchKey];
    if (!before) return null;
    const { result: _result, outcome: _outcome, ...kept } = before;
    const after: MatchResult = { ...kept, sides: before.sides.map((s) => ({ ...s, disqualified: next.dq[s.id] ?? [] })), ...(next.result ? { result: next.result } : {}), ...(next.outcome ? { outcome: next.outcome } : {}) };
    const way = correctionInTheWay(state, matchKey, after);
    if (!way) return null;
    const nameOf = (k: string) => matchName(state.matches.byKey[k]!.match);
    if (way.started.length > 0) return { refuse: PLAYOFF_SAYS.correctionStarted(nameOf(matchKey), way.started.map(nameOf)) };
    if (way.loaded.length > 0) return { refuse: PLAYOFF_SAYS.correctionUnload(nameOf(matchKey), way.loaded.map(nameOf)) };
    const alliance = (r: MatchResult) => {
      const w = playoffWinner(r, slice.bracket.dqLosesForAlliance);
      return w === 'red' || w === 'blue' ? slice.bracket.matchSeries[matchKey]![w] : null;
    };
    return { confirm: PLAYOFF_SAYS.correctionMoves(nameOf(matchKey), alliance(before), alliance(after)) };
  }

  /** The sides of a playoff match: each alliance's lineup, as many as a side holds. */
  #sides(red: number, blue: number): Array<{ id: string; teams: string[] }> {
    const view = selectionView(this.#slice);
    const profile = this.e.profile()!;
    const per = shapeFromProfile(profile, (this.e.settings()?.tables ?? []).map((t) => t.tableId)).teamsPerSide;
    const { run } = this.#slice.selection;
    const middle = this.e.pack()?.alliances?.selection?.captainInMiddle === true;
    const lineup = (n: number) => {
      const teams = (view?.alliances.find((a) => a.alliance === n)?.lineup ?? []).slice(0, per);
      // Until the desk sets who plays: first pick, captain, second pick where the manual puts the captain in the middle.
      return run && middle && !this.#slice.lineups?.[n] && teams.length > 1 ? [teams[1]!, teams[0]!, ...teams.slice(2)] : teams;
    };
    return [
      { id: 'red', teams: lineup(red) },
      { id: 'blue', teams: lineup(blue) },
    ];
  }

  #schedule(actor: Actor, w: Extract<PlayoffWrite, { kind: 'schedule' }>): AnyEnvelope {
    // A match on the schedule keeps its field and time when a correction changes its alliances; retime() moves it later if they need rest.
    const existing = this.d.state().matches.byKey[w.matchKey]?.match;
    const fieldId = existing?.fieldId ?? this.#slice.bracket.fieldId ?? this.e.settings()!.fields[0]?.fieldId ?? '1';
    const scheduledStart = existing?.scheduledStart ?? formatAt(new Date(Math.max(newPlayoffStart(this.d.state(), this.#pace(), this.d.now().getTime(), w, fieldId), plannedPlayoffStart(this.e, w.seriesId, this.d.now().getTime()))));
    const data = {
      matchKey: w.matchKey,
      level: w.level,
      number: w.number,
      set: w.set,
      fieldId,
      scheduledStart,
      sides: this.#sides(w.red, w.blue),
      seriesId: w.seriesId,
      alliances: { red: w.red, blue: w.blue },
    };
    return this.#write(actor, 'match.scheduled', data, w.matchKey);
  }
}
