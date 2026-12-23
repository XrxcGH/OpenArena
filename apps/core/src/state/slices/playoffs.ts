import type { AnyEnvelope } from '@openarena/event-log';
import { emptyPlayoffs, runView, type PickClock, type PlayoffsSlice, type SelectionRun, type SelectionSettings, type SelectionStep } from '@openarena/domain';
import type { BracketMatch, FinalsRule, PlayoffFormat } from '@openarena/schemas';

const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** The slice with these teams not taking part. No key when there are none, as an older snapshot has it. */
function withOut(slice: PlayoffsSlice, out: string[]): PlayoffsSlice {
  const { notPlaying: _was, ...rest } = slice;
  return out.length > 0 ? { ...rest, notPlaying: out } : rest;
}

function startedRun(r: Partial<SelectionRun>, count: number, picks: number, at: string): SelectionRun {
  return {
    size: num(r.size, picks + 1),
    playing: num(r.playing, picks + 1),
    count: num(r.count, count),
    down: Array.isArray(r.down) ? r.down.map((x) => x !== false) : [true, false, true],
    skippedCaptains: r.skippedCaptains === true,
    absent: Array.isArray(r.absent) ? r.absent.map(String) : [],
    steps: [],
    clock: r.clock ?? { mode: 'off', leftMs: 0, ofMs: 0, at },
    invite: null,
    rev: 1,
  };
}

/** Every pick taken back: roll call is open again. A team that was not here at its turn is asked again. */
function takenBack(slice: PlayoffsSlice, run: SelectionRun): PlayoffsSlice {
  const gone = runView(slice.selection.seedOrder, run).list.filter((t) => t.st === 'gone').map((t) => t.team);
  const came = run.absent.filter((t) => !gone.includes(t));
  const here = [...(slice.rollCall?.here ?? []).filter((t) => !gone.includes(t) && !came.includes(t)), ...came];
  return { ...withOut(slice, (slice.notPlaying ?? []).filter((t) => !came.includes(t))), selection: emptyPlayoffs().selection, rollCall: { here, paged: [], clock: null } };
}

/**
 * Alliance selection and the bracket, from OpenArena's own events only. The
 * default parameter lets a snapshot from before playoffs, which has no
 * playoffs key, keep loading.
 */
export function playoffsSlice(slice: PlayoffsSlice = emptyPlayoffs(), ev: AnyEnvelope): PlayoffsSlice {
  if (ev.source !== 'openarena') return slice;
  const d = ev.data as Record<string, unknown>;
  const sel = slice.selection;
  switch (ev.type) {
    case 'alliances.selection.started': {
      if (slice.bracket.published) return slice;
      return {
        ...slice,
        selection: {
          status: 'open',
          startedEventId: ev.id,
          allianceCount: num(d.allianceCount),
          picksPerAlliance: num(d.picksPerAlliance),
          captainPromotion: d.captainPromotion === true,
          declinedCannotBePicked: d.declinedCannotBePicked === true,
          backupsAllowed: d.backups === true,
          ...(d.incompleteAlliances === true ? { incompleteAlliances: true } : {}),
          formatId: str(d.formatId),
          seedOrder: Array.isArray(d.seedOrder) ? d.seedOrder.map(String) : [],
          asOfMatch: str(d.asOfMatch),
          answers: [],
          finalEventId: null,
          ...(d.run && typeof d.run === 'object' ? { run: startedRun(d.run as Partial<SelectionRun>, num(d.allianceCount), num(d.picksPerAlliance), ev.at) } : {}),
        },
        backups: [],
      };
    }
    case 'alliances.selection.step': {
      const run = sel.run;
      if (sel.status !== 'open' || !run) return slice;
      const step = {
        kind: d.kind,
        ...(typeof d.team === 'string' ? { team: d.team } : {}),
        ...(typeof d.alliance === 'number' ? { alliance: d.alliance } : {}),
        ...(d.given === true ? { given: true } : {}),
        ...(d.back ? { back: d.back as PickClock } : {}),
        eventId: ev.id,
      } as SelectionStep;
      return { ...slice, selection: { ...sel, run: { ...run, steps: [...run.steps, step], clock: d.clock as PickClock, invite: null, rev: run.rev + 1 } } };
    }
    case 'alliances.selection.clock': {
      const run = sel.run;
      if (sel.status !== 'open' || !run) return slice;
      const invite = d.invite && typeof d.invite === 'object' ? (d.invite as SelectionRun['invite']) : null;
      return { ...slice, selection: { ...sel, run: { ...run, clock: d.clock as PickClock, invite, rev: run.rev + 1 } } };
    }
    case 'alliances.selection.settings':
      return d.set && typeof d.set === 'object' ? { ...slice, settings: { ...slice.settings, ...(d.set as Partial<SelectionSettings>) } } : slice;
    case 'alliances.rollCall': {
      if (sel.status !== 'none') return slice;
      const was = slice.rollCall ?? { here: [], paged: [], clock: null };
      const teams = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
      const off = teams(d.notAsked);
      const add = teams(d.here);
      const here = [...was.here.filter((t) => !off.includes(t) && !add.includes(t)), ...add];
      const next = withOut(slice, (slice.notPlaying ?? []).filter((t) => !add.includes(t) && !off.includes(t)));
      return { ...next, rollCall: { here, paged: Array.isArray(d.paged) ? teams(d.paged) : was.paged, clock: 'clock' in d ? ((d.clock as PickClock | null) ?? null) : was.clock } };
    }
    case 'alliances.lineup.set': {
      const teams = Array.isArray(d.teams) ? d.teams.map(String) : [];
      return { ...slice, lineups: { ...slice.lineups, [num(d.alliance)]: teams } };
    }
    case 'alliances.selection.pick': {
      if (sel.status !== 'open') return slice;
      const response = d.response === 'declined' ? 'declined' : 'accepted';
      return { ...slice, selection: { ...sel, answers: [...sel.answers, { eventId: ev.id, alliance: num(d.alliance), team: String(d.team), response }] } };
    }
    case 'alliances.selection.undone': {
      if (slice.bracket.published) return slice;
      if (sel.finalEventId !== null && d.supersedes === sel.finalEventId) return { ...slice, selection: { ...sel, status: 'open', finalEventId: null } };
      if (sel.run) {
        const step = sel.run.steps[sel.run.steps.length - 1];
        if (sel.status !== 'open') return slice;
        if (d.supersedes === sel.startedEventId) return takenBack(slice, sel.run);
        if (!step || d.supersedes !== step.eventId) return slice;
        return { ...slice, selection: { ...sel, run: { ...sel.run, steps: sel.run.steps.slice(0, -1), clock: d.clock as PickClock, invite: null, rev: sel.run.rev + 1 } } };
      }
      const last = sel.answers[sel.answers.length - 1];
      if (sel.status === 'open' && last && d.supersedes === last.eventId) return { ...slice, selection: { ...sel, answers: sel.answers.slice(0, -1) } };
      return slice;
    }
    case 'alliances.selection.takingPart': {
      if (slice.bracket.published) return slice;
      const team = String(d.team);
      const out = (slice.notPlaying ?? []).filter((t) => t !== team);
      if (d.takingPart === false) out.push(team);
      return withOut(slice, out);
    }
    case 'alliances.final': {
      if (sel.status === 'open') return { ...slice, selection: { ...sel, status: 'final', finalEventId: ev.id } };
      const b = d.backup as { alliance?: unknown; replaced?: unknown; backup?: unknown } | undefined;
      if (slice.bracket.published && b && typeof b === 'object') {
        const alliance = num(b.alliance);
        const { [alliance]: set, ...others } = slice.lineups ?? {};
        const lineups = set ? { lineups: { ...others, [alliance]: set.map((t) => (t === String(b.replaced) ? String(b.backup) : t)) } } : {};
        return { ...slice, ...lineups, backups: [...slice.backups, { eventId: ev.id, alliance, replaced: String(b.replaced), backup: String(b.backup) }] };
      }
      return slice;
    }
    case 'playoff.bracket.published': {
      if (sel.status !== 'final' || slice.bracket.published) return slice;
      const kind = d.kind === 'singleElimination' || d.kind === 'bestOf' ? d.kind : 'doubleElimination';
      const format: PlayoffFormat = {
        id: String(d.format),
        label: String(d.label ?? d.format),
        alliances: num(d.allianceCount, sel.allianceCount),
        kind,
        tiesReplay: d.tiesReplay !== false,
        ...(d.finals && typeof d.finals === 'object' ? { finals: d.finals as FinalsRule } : {}),
        matches: Array.isArray(d.matches) ? (d.matches as BracketMatch[]) : [],
      };
      return {
        ...slice,
        bracket: { ...slice.bracket, published: true, format, fieldId: str(d.fieldId), dqLosesForAlliance: d.dqLosesForAlliance === true },
      };
    }
    case 'playoff.bracket.advanced': {
      if (!slice.bracket.published) return slice;
      const a = { eventId: ev.id, seriesId: String(d.seriesId), winner: num(d.winner), loser: num(d.loser), matchKey: String(d.matchKey ?? '') };
      return { ...slice, bracket: { ...slice.bracket, advanced: [...slice.bracket.advanced, a] } };
    }
    case 'match.scheduled': {
      const al = d.alliances as { red?: unknown; blue?: unknown } | undefined;
      if (typeof d.seriesId !== 'string' || typeof d.matchKey !== 'string' || !al || typeof al !== 'object') return slice;
      const entry = { seriesId: d.seriesId, red: num(al.red), blue: num(al.blue) };
      return { ...slice, bracket: { ...slice.bracket, matchSeries: { ...slice.bracket.matchSeries, [d.matchKey]: entry } } };
    }
    default:
      return slice;
  }
}
