// What the robot pages say after an action the core did while the event log could not take it yet.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { robotAction } from '../src/pages/robotApi.js';

const answers = (body: object) => vi.stubGlobal('fetch', async () => ({ json: async () => body }));
afterEach(() => vi.unstubAllGlobals());

describe('robotAction', () => {
  it('tells an action that is not saved yet from one that is, and neither is a refusal', async () => {
    answers({ ok: true, saved: false });
    expect(await robotAction('team-stop')).toEqual({ refused: null, notSaved: 'Done, but not saved to the event log yet.' });
    answers({ ok: true });
    expect(await robotAction('team-stop')).toEqual({ refused: null, notSaved: null });
  });

  it('gives the sentence of a refusal', async () => {
    answers({ ok: false, says: 'No robot.' });
    expect(await robotAction('disable')).toEqual({ refused: 'No robot.', notSaved: null });
  });
});
