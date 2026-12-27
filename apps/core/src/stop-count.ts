/**
 * Every stop of this run, counted, so a start pressed before one never acts after it. /api/state and /api/robot give
 * the count as `stops`, and a page sends back the one it showed with every start. An older one is refused, and so is
 * one of an earlier run: whoever pressed has not seen what happened since. It counts at once, also for a stop that
 * still waits for the disk.
 *
 * A start with no value, from a script or a page of an older version, is refused when a Stop All or an emergency came
 * after the match was loaded. Loading it again shows that somebody looked at the field.
 */

import { randomUUID } from 'node:crypto';
import type { AnyEnvelope } from '@openarena/event-log';
import { says, type MessageId } from '@openarena/domain';

/** `robot`: one robot or a bench test was stopped. It refuses robot starts only. */
type Stop = 'stopAll' | 'emergency' | 'match' | 'hold' | 'robot';

/** The one that says most comes first. */
const SAYS: ReadonlyArray<[Stop, MessageId]> = [['stopAll', 'late.stopAll'], ['emergency', 'late.emergency'], ['match', 'late.match'], ['hold', 'late.hold'], ['robot', 'late.robot']];

function stopOf(ev: Pick<AnyEnvelope, 'type' | 'data'>): Stop | null {
  if (ev.type === 'desk.robot.stopAll') return 'stopAll';
  if (ev.type === 'match.aborted') return (ev.data as { cause?: unknown }).cause === 'stopAll' ? 'stopAll' : 'match';
  if (ev.type === 'emergency.raised') return 'emergency';
  return ev.type === 'desk.hold.set' ? 'hold' : null;
}

export class StopCount {
  readonly #run = randomUUID();
  #count = 0;
  /** The count at the last stop of each kind. */
  readonly #last = new Map<Stop, number>();
  /** Matches loaded since the last Stop All and the last emergency. */
  readonly #loaded = new Set<string>();

  /** `log`: what earlier runs wrote, oldest first. */
  constructor(log: Iterable<AnyEnvelope>) {
    for (const ev of log) this.see(ev);
  }

  /** Called for each event before anything else is done with it. */
  see(ev: Pick<AnyEnvelope, 'type' | 'data'>): void {
    if (ev.type === 'match.loaded') this.#loaded.add(String((ev.data as { matchKey?: unknown }).matchKey));
    const stop = stopOf(ev);
    if (!stop) return;
    this.stopped(stop);
    if (stop === 'stopAll' || stop === 'emergency') this.#loaded.clear();
  }

  /** A stop that may leave no event: nothing ran yet, but what would start it can be on its way. */
  stopped(stop: Stop): void {
    this.#last.set(stop, (this.#count += 1));
  }

  /** What a page sends back with a start. */
  value(): string {
    return `${this.#run}.${this.#count}`;
  }

  /** Why a start with this value came too late, or null. `matchKey`: the match it starts. A robot start has none, and passes without a value. */
  late(value: unknown, matchKey?: string): string | null {
    if (value === undefined) return matchKey === undefined || this.#loaded.has(matchKey) ? null : says('late.noValue');
    if (value === this.value()) return null;
    const [run, count] = String(value).split('.');
    if (run !== this.#run || !(Number(count) <= this.#count)) return says('late.restarted');
    const id = SAYS.find(([stop]) => (stop !== 'robot' || matchKey === undefined) && (this.#last.get(stop) ?? 0) > Number(count))?.[1];
    return id ? says(id) : null;
  }
}
