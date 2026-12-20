/**
 * Replays every golden all-in-one log through the core's pure reducer: twice
 * gives byte-identical canonical state, and the state holds every committed
 * result with its correction.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseNdjson, type AnyEnvelope } from '@fieldside/event-log';
import { replay, stateDigestInput } from '../src/state/reduce.js';

const dir = new URL('../../../packages/event-log/fixtures/golden/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.ndjson')).sort();

describe('golden logs through the reducer', () => {
  it('finds a golden log per program', () => {
    expect(files.length).toBe(4);
  });

  it.each(files)('%s replays to identical state and keeps every result', (file) => {
    const events = parseNdjson(readFileSync(new URL(file, dir), 'utf8')).events as AnyEnvelope[];
    const a = stateDigestInput(replay(events));
    const b = stateDigestInput(replay(events));
    expect(a).toBe(b);

    const state = replay(events);
    expect(state.meta.lastSeq).toBe(events.length);
    expect(state.mode.fieldMode).toBe('allInOne');
    const finals = events.filter((e) => e.type === 'score.final');
    expect(Object.keys(state.scoring.results).sort()).toEqual(finals.map((e) => e.data.matchKey as string).sort());
    for (const result of Object.values(state.scoring.results)) {
      expect(result.official).toBe(true);
      expect(result.source).toBe('fieldside');
    }
    const corrected = events.find((e) => e.type === 'score.corrected')!;
    expect(state.scoring.corrections).toHaveLength(1);
    expect(state.scoring.results[corrected.data.matchKey as string]?.supersedes).toBe(corrected.data.supersedes);
    const rankings = events.filter((e) => e.type === 'rankings.updated');
    if (rankings.length > 0) {
      const last = rankings.at(-1)!;
      expect(state.rankings.standings?.asOfMatch).toBe(last.data.asOfMatch);
      expect(state.rankings.standings?.rows.length).toBeGreaterThan(0);
    }
  });
});
