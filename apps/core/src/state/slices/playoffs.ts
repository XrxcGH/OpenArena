import type { AnyEnvelope } from '@openarena/event-log';
import { emptyPlayoffs, type PlayoffsSlice } from '@openarena/domain';
import type { BracketMatch, FinalsRule, PlayoffFormat } from '@openarena/schemas';

const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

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
        },
        backups: [],
      };
    }
    case 'alliances.selection.pick': {
      if (sel.status !== 'open') return slice;
      const response = d.response === 'declined' ? 'declined' : 'accepted';
      return { ...slice, selection: { ...sel, answers: [...sel.answers, { eventId: ev.id, alliance: num(d.alliance), team: String(d.team), response }] } };
    }
    case 'alliances.selection.undone': {
      if (slice.bracket.published) return slice;
      if (sel.finalEventId !== null && d.supersedes === sel.finalEventId) return { ...slice, selection: { ...sel, status: 'open', finalEventId: null } };
      const last = sel.answers[sel.answers.length - 1];
      if (sel.status === 'open' && last && d.supersedes === last.eventId) return { ...slice, selection: { ...sel, answers: sel.answers.slice(0, -1) } };
      return slice;
    }
    case 'alliances.selection.takingPart': {
      if (slice.bracket.published) return slice;
      const team = String(d.team);
      const { notPlaying = [], ...rest } = slice;
      const out = notPlaying.filter((t) => t !== team);
      if (d.takingPart === false) out.push(team);
      return out.length > 0 ? { ...rest, notPlaying: out } : rest;
    }
    case 'alliances.final': {
      if (sel.status === 'open') return { ...slice, selection: { ...sel, status: 'final', finalEventId: ev.id } };
      const b = d.backup as { alliance?: unknown; replaced?: unknown; backup?: unknown } | undefined;
      if (slice.bracket.published && b && typeof b === 'object') {
        return { ...slice, backups: [...slice.backups, { eventId: ev.id, alliance: num(b.alliance), replaced: String(b.replaced), backup: String(b.backup) }] };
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
