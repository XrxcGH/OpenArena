/** What a Stop All did to the matches, in words, for whoever pressed it: which ones it stopped, and what the time it was on its way changed. */

import { andList, matchName, type MatchRecord } from '@openarena/domain';

/** A clock that reads this much later may only be another clock. */
const SLACK_MS = 500;

export interface StopWords {
  /** The stopped matches: "Qualification 1". */
  stopped?: string;
  /** A stopped match that started after the press, or one that was over before the stop arrived. */
  note?: string;
}

/** `pressedAt`: when the press was made. `matchMs`: how long a match runs, or null when that is not known. */
export function stopWords(byKey: Readonly<Record<string, MatchRecord>>, aborted: readonly string[], pressedAt: number | null, now: number, matchMs: number | null): StopWords {
  const records = aborted.flatMap((k) => (byKey[k] ? [byKey[k]] : []));
  const names = (list: MatchRecord[]) => andList(list.map((r) => matchName(r.match)));
  const startOf = (r: MatchRecord) => Date.parse(r.startedAt ?? '');
  const notes: string[] = [];
  if (pressedAt !== null) {
    const after = records.filter((r) => startOf(r) > pressedAt + SLACK_MS && startOf(r) <= now);
    if (after.length > 0) notes.push(`${names(after)} started after the press and was stopped too.`);
    const over = matchMs === null ? [] : Object.values(byKey).filter((r) => r.state === 'scoring' && startOf(r) <= pressedAt && pressedAt < startOf(r) + matchMs && now >= startOf(r) + matchMs);
    if (over.length > 0) notes.push(`${names(over)} still ran at the press, but was over before Stop All arrived. Tell the head referee.`);
  }
  return { ...(records.length > 0 ? { stopped: names(records) } : {}), ...(notes.length > 0 ? { note: notes.join(' ') } : {}) };
}
