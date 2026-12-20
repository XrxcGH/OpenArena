/**
 * Public-state fixtures for surface tests. Team numbers come from the
 * fixture range; team names are made up.
 */
import type { MatchRecord, PublicState } from '../shared/model.js';

export const T0 = Date.parse('2026-12-20T09:00:00.000-08:00');
export const iso = (ms: number) => new Date(ms).toISOString();

export function record(n: number, state: string, red: string[], blue: string[], extra: Partial<MatchRecord> = {}): MatchRecord {
  return {
    match: { matchKey: `demo:qm${n}`, level: 'qualification', number: n, fieldId: '1', scheduledStart: iso(T0 + (n - 1) * 7 * 60_000), sides: [{ id: 'red', teams: red }, { id: 'blue', teams: blue }] },
    state,
    isReplay: false,
    period: null,
    startedAt: null,
    ...extra,
  };
}

export function stateWith(records: MatchRecord[], patch: Partial<PublicState> = {}): PublicState {
  return {
    meta: { stream: 'fieldside:demo', lastSeq: 10, eventKey: 'demo', program: 'ftc' },
    mode: { fieldMode: 'allInOne', fieldSystem: null, official: false },
    matches: {
      byKey: Object.fromEntries(records.map((r) => [r.match.matchKey, r])),
      order: records.map((r) => r.match.matchKey),
      onField: Object.fromEntries(records.filter((r) => ['loaded', 'running', 'scoring', 'underReview', 'committed', 'aborted'].includes(r.state)).map((r) => [r.match.fieldId, r.match.matchKey])),
    },
    results: {},
    rankings: { standings: null },
    alerts: { emergency: null, statusCard: null },
    teams: { '99901': 'Gearheads', '99902': 'Bolt Brigade' },
    ...patch,
  };
}
