import type { AnyEnvelope, DeskPracticeClosed, MatchScheduled, SchedulePublished } from '@openarena/event-log';
import type { PracticeSlice } from '@openarena/domain';

const EMPTY: PracticeSlice = { lastNumber: 0, discarded: 0 };

/**
 * Practice numbers and discards. The default parameter lets a beta.2
 * snapshot, which has no practice key, keep loading.
 */
export function practiceSlice(slice: PracticeSlice = EMPTY, ev: AnyEnvelope): PracticeSlice {
  switch (ev.type) {
    case 'match.scheduled': {
      const m = ev.data as unknown as MatchScheduled;
      return m.level === 'practice' && m.number > slice.lastNumber ? { ...slice, lastNumber: m.number } : slice;
    }
    case 'schedule.published': {
      const top = (ev.data as unknown as SchedulePublished).matches.filter((m) => m.level === 'practice').reduce((n, m) => Math.max(n, m.number), slice.lastNumber);
      return top > slice.lastNumber ? { ...slice, lastNumber: top } : slice;
    }
    case 'desk.practice.closed': {
      const d = ev.data as unknown as DeskPracticeClosed;
      return d.outcome === 'discarded' ? { ...slice, discarded: slice.discarded + 1 } : slice;
    }
    default:
      return slice;
  }
}
