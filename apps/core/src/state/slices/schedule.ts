import type { AnyEnvelope, ScheduleGenerated, SchedulePublished } from '@fieldside/event-log';
import type { QualityCheck, ScheduleDraft, ScheduleRequest, ScheduleSlice, ScheduledMatch } from '@fieldside/domain';

/** Drafts kept in state; older ones stay in the log. */
export const DRAFTS_KEPT = 5;

/** `schedule.generated` carries the draft body (request, matches, quality) beside the shared fields; it is private. */
interface GeneratedBody extends ScheduleGenerated {
  request?: ScheduleRequest;
  matches?: ScheduledMatch[];
  quality?: QualityCheck[];
}

export function scheduleSlice(slice: ScheduleSlice, ev: AnyEnvelope): ScheduleSlice {
  if (ev.type === 'schedule.generated') {
    const data = ev.data as unknown as GeneratedBody;
    if (!data.request || !data.matches) return slice;
    const draft: ScheduleDraft = { draftId: data.draftId, seed: data.seed, method: data.method, request: data.request, matches: data.matches, quality: data.quality ?? [] };
    const ids = [...Object.keys(slice.drafts).filter((id) => id !== draft.draftId), draft.draftId].slice(-DRAFTS_KEPT);
    const drafts: Record<string, ScheduleDraft> = {};
    for (const id of ids) drafts[id] = id === draft.draftId ? draft : slice.drafts[id]!;
    return { ...slice, drafts, latestDraftId: draft.draftId };
  }
  if (ev.type === 'schedule.published') {
    const data = ev.data as unknown as SchedulePublished;
    return slice.publishedLevels.includes(data.level) ? slice : { ...slice, publishedLevels: [...slice.publishedLevels, data.level] };
  }
  return slice;
}
