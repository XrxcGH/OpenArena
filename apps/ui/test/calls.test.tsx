// A call from a referee or scorer tablet at the desk: who, from where, and an entry that stays until it is answered.
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { initialState, openCalls, type DeskInfo, type EmergencyCall } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { CallStrip, callWords } from '../src/shell/Calls.js';

(globalThis as { window?: unknown }).window ??= {};
const ctx: DeskContextValue = { desk: {} as DeskInfo, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };
const call = (over: Partial<EmergencyCall> = {}): EmergencyCall => ({ callId: 'call-1', from: 'ref1', label: 'RED NEAR', fieldId: '1', matchKey: null, at: '2027-02-06T18:00:00.000Z', answeredAt: null, ...over });
const strip = (calls: EmergencyCall[]) => renderToString(<DeskContext.Provider value={ctx}><CallStrip state={{ ...initialState(), calls }} /></DeskContext.Provider>);

describe('an emergency call at the desk', () => {
  it('names the place and the field, says the match goes on, and has one Answer for each call', () => {
    const html = strip([call(), call({ callId: 'call-2', from: 'blueScorer', label: 'BLUE SCORER' })]);
    expect(html).toContain('role="alert"');
    expect(html).toContain('RED NEAR, Field 1');
    expect(html).toContain('BLUE SCORER, Field 1');
    expect(html).toContain('The match was not stopped.');
    expect(html.match(/>Answer</g)).toHaveLength(2);
    expect(html).not.toMatch(/[\u2013\u2014]/);
  });

  it('adds the name from the crew list', () => {
    expect(callWords(call(), 'Referee One', initialState())).toBe('RED NEAR (Referee One), Field 1');
  });

  it('is gone once it is answered', () => {
    const answered = call({ answeredAt: '2027-02-06T18:01:00.000Z' });
    expect(openCalls([answered])).toEqual([]);
    expect(strip([answered])).toBe('');
    expect(strip([])).toBe('');
  });
});
