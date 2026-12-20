import type { AnyEnvelope } from '@fieldside/event-log';
import type { RankingsSlice } from '@fieldside/domain';

/** Rankings are computed by the rankings lane; this slice keeps the last published standings. */
export function rankingsSlice(slice: RankingsSlice, _ev: AnyEnvelope): RankingsSlice {
  return slice;
}
