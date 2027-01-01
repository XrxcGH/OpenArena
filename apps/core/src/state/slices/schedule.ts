import type { AnyEnvelope, DeskDaySaved, DeskDayTimes, DeskScheduleEdited, ScheduleGenerated, SchedulePublished } from '@openarena/event-log';
import { noShowsBefore, type ScheduleEditChange } from '@openarena/domain';
import type { DayPlan, QualityCheck, ScheduleDraft, ScheduleEdit, ScheduleFitFacts, ScheduleRequest, ScheduleSlice, ScheduledMatch, Side } from '@openarena/domain';

/** Drafts kept in state; older ones stay in the log. */
export const DRAFTS_KEPT = 5;

/** `schedule.generated` carries the draft body (request, matches, quality) beside the shared fields; it is private. */
interface GeneratedBody extends ScheduleGenerated {
  request?: ScheduleRequest;
  matches?: ScheduledMatch[];
  quality?: QualityCheck[];
  /** Only on a draft made to fit its days. */
  fit?: ScheduleFitFacts;
  madeWith?: ScheduleDraft['madeWith'];
  differs?: string[];
  dayPlan?: true;
}

export function scheduleSlice(slice: ScheduleSlice, ev: AnyEnvelope): ScheduleSlice {
  if (ev.type === 'schedule.generated') {
    const data = ev.data as unknown as GeneratedBody;
    if (!data.request || !data.matches) return slice;
    const draft: ScheduleDraft = { draftId: data.draftId, seed: data.seed, method: data.method, request: data.request, matches: data.matches, quality: data.quality ?? [], ...(data.fit ? { fit: data.fit } : {}), ...(data.madeWith ? { madeWith: data.madeWith } : {}), ...(data.differs ? { differs: data.differs } : {}), ...(data.dayPlan ? { dayPlan: true } : {}) };
    const ids = [...Object.keys(slice.drafts).filter((id) => id !== draft.draftId), draft.draftId].slice(-DRAFTS_KEPT);
    const drafts: Record<string, ScheduleDraft> = {};
    for (const id of ids) drafts[id] = id === draft.draftId ? draft : slice.drafts[id]!;
    return { ...slice, drafts, latestDraftId: draft.draftId };
  }
  if (ev.type === 'schedule.published') {
    const data = ev.data as unknown as SchedulePublished;
    return slice.publishedLevels.includes(data.level) ? slice : { ...slice, publishedLevels: [...slice.publishedLevels, data.level] };
  }
  if (ev.type === 'desk.day.saved') {
    const d = ev.data as unknown as DeskDaySaved;
    const before = slice.day;
    // A draft made from the plan is not a change to undo.
    const previous = d.draftId ? before?.previous : before?.plan;
    const plan = d.plan as DayPlan;
    const over = Object.entries(before?.over ?? {}).filter(([id]) => plan.blocks.some((b) => b.id === id && b.pressed));
    return { ...slice, day: { plan, rev: d.rev, change: d.change, at: ev.at, ...(previous ? { previous } : {}), ...(d.draftId ? { draftId: d.draftId } : {}), ...(over.length > 0 ? { over: Object.fromEntries(over) } : {}) } };
  }
  if (ev.type === 'match.started') {
    const { day } = slice;
    const ended = day?.plan.blocks?.filter((b) => b.pressed && !day.over?.[b.id]) ?? [];
    return day && ended.length > 0 ? { ...slice, day: { ...day, over: { ...day.over, ...Object.fromEntries(ended.map((b) => [b.id, ev.at])) } } } : slice;
  }
  if (ev.type === 'desk.day.times') {
    const { rev } = ev.data as unknown as DeskDayTimes;
    return slice.day && rev > slice.day.rev ? { ...slice, day: { ...slice.day, rev } } : slice;
  }
  if (ev.type === 'desk.schedule.edited') {
    // The matches slice takes the new sides from match.scheduled; this keeps the record of the change.
    const d = ev.data as unknown as DeskScheduleEdited;
    const surrogateIn = d.kind === 'withdraw' ? (d.changes ?? []).filter((c) => (c.before as Side[]).some((s) => (s.surrogates ?? []).includes(d.team))).map((c) => c.matchKey) : [];
    const noShowIn = d.kind === 'withdraw' ? noShowsBefore(d.team, (d.changes ?? []) as unknown as ScheduleEditChange[]) : {};
    const replacement = d.kind === 'withdraw' ? d.replacement : null;
    const replacementIn = replacement ? (d.changes ?? []).filter((c) => !(c.before as Side[]).some((s) => s.teams.includes(replacement))).map((c) => c.matchKey) : undefined;
    const edit: ScheduleEdit = { seq: ev.seq, at: ev.at, kind: d.kind, team: d.team, replacement: d.replacement ?? null, counts: d.counts ?? null, surrogate: d.surrogate === true, matchKeys: d.matchKeys, ...(surrogateIn.length > 0 ? { surrogateIn } : {}), ...(Object.keys(noShowIn).length > 0 ? { noShowIn } : {}), ...(replacementIn ? { replacementIn } : {}), reason: d.reason, byRole: d.byRole };
    return { ...slice, edits: [...(slice.edits ?? []), edit] };
  }
  return slice;
}
