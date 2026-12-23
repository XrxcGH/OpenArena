import type { AnyEnvelope, DeskScheduleEdited, ScheduleGenerated, SchedulePublished } from '@openarena/event-log';
import type { QualityCheck, ScheduleDraft, ScheduleFitFacts, ScheduleRequest, ScheduleSlice, ScheduledMatch } from '@openarena/domain';

/** Drafts kept in state; older ones stay in the log. */
export const DRAFTS_KEPT = 5;

/** `schedule.generated` carries the draft body (request, matches, quality) beside the shared fields; it is private. */
interface GeneratedBody extends ScheduleGenerated {
  request?: ScheduleRequest;
  matches?: ScheduledMatch[];
  quality?: QualityCheck[];
  /** Only on a draft made to fit its days. */
  fit?: ScheduleFitFacts;
}

export function scheduleSlice(slice: ScheduleSlice, ev: AnyEnvelope): ScheduleSlice {
  if (ev.type === 'schedule.generated') {
    const data = ev.data as unknown as GeneratedBody;
    if (!data.request || !data.matches) return slice;
    const draft: ScheduleDraft = { draftId: data.draftId, seed: data.seed, method: data.method, request: data.request, matches: data.matches, quality: data.quality ?? [], ...(data.fit ? { fit: data.fit } : {}) };
    const ids = [...Object.keys(slice.drafts).filter((id) => id !== draft.draftId), draft.draftId].slice(-DRAFTS_KEPT);
    const drafts: Record<string, ScheduleDraft> = {};
    for (const id of ids) drafts[id] = id === draft.draftId ? draft : slice.drafts[id]!;
    return { ...slice, drafts, latestDraftId: draft.draftId };
  }
  if (ev.type === 'schedule.published') {
    const data = ev.data as unknown as SchedulePublished;
    return slice.publishedLevels.includes(data.level) ? slice : { ...slice, publishedLevels: [...slice.publishedLevels, data.level] };
  }
  if (ev.type === 'desk.schedule.edited') {
    // The matches slice takes the new sides from match.scheduled; this keeps the record of the change.
    const d = ev.data as unknown as DeskScheduleEdited;
    const edit = { seq: ev.seq, at: ev.at, kind: d.kind, team: d.team, replacement: d.replacement ?? null, counts: d.counts ?? null, surrogate: d.surrogate === true, matchKeys: d.matchKeys, reason: d.reason, byRole: d.byRole };
    return { ...slice, edits: [...(slice.edits ?? []), edit] };
  }
  return slice;
}
