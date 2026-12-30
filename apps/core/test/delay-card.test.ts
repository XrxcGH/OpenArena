/** A delay card is about a field: it ends with the next match there, and never stays up past its own day. */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AnyEnvelope } from '@openarena/event-log';
import { initialState } from '@openarena/domain';
import { startCore, type RunningCore } from '../src/core.js';
import { alertsSlice } from '../src/state/slices/alerts.js';
import { Device } from './device.js';

const CODE = 'delay-admin-k7q';

describe('the card in the log', () => {
  const ev = (type: string, data: object) => ({ type, data, at: '2027-03-13T18:00:00.000Z', id: 'e1' }) as unknown as AnyEnvelope;
  const after = (card: object, fieldId: string) => [ev('desk.status.card', { kind: 'technicalDelay', message: '', returnAt: null, ...card }), ev('match.started', { matchKey: 'q1', fieldId })].reduce(alertsSlice, initialState().alerts).statusCard;

  it('ends with the next start on its own field only', () => {
    expect(after({ fieldId: '1' }, '1')).toBeNull();
    expect(after({ fieldId: '1' }, '2')).toMatchObject({ fieldId: '1' });
    expect(after({ fieldId: null }, '1')).toMatchObject({ fieldId: null });
  });

  it('stays as it was in a log from before it had a field', () => {
    expect(after({}, '1')).toEqual({ kind: 'technicalDelay', message: '', returnAt: null, raisedAt: '2027-03-13T18:00:00.000Z' });
  });
});

describe('the card from the desk', () => {
  let root: string;
  let core: RunningCore;
  let desk: Device;
  let clock = new Date('2027-03-13T17:00:00-08:00');
  const card = () => core.state().alerts.statusCard;
  const show = (body: object) => desk.post('/api/status-card', { kind: 'technicalDelay', message: '', ...body });
  const fields = (n: number) => Array.from({ length: n }, (_, i) => ({ fieldId: String(i + 1), label: `Field ${i + 1}` }));

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'openarena-delay-'));
    core = await startCore({ dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'delay', program: 'ftc', version: 'test' }, { now: () => clock, dayCheckMs: 50 });
    desk = new Device(() => `http://127.0.0.1:${core.port}`);
    expect((await desk.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
    const settings = { eventKey: 'delay', name: 'Delay scrimmage', shortName: 'Delay', startDate: '2027-03-13', endDate: '2027-03-14', timeZone: 'America/Los_Angeles', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', fields: fields(2) };
    const set = await desk.post('/api/event/settings', { settings });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect((await desk.post('/api/wizard/finish')).status).toBe(200);
  }, 60_000);
  afterAll(async () => {
    await core.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('names one field or all fields, and only for a delay', async () => {
    expect((await show({ fieldId: '2' })).status).toBe(200);
    expect(card()).toMatchObject({ fieldId: '2' });
    expect((await show({})).status).toBe(200);
    expect(card()).toMatchObject({ fieldId: null });
    expect((await show({ fieldId: '7' })).status).toBe(400);
    expect((await show({ kind: 'lunch', fieldId: '2' })).status).toBe(200);
    expect(card()).not.toHaveProperty('fieldId');
  });

  it('comes down at midnight at the event, and a lunch card does not', async () => {
    clock = new Date('2027-03-14T00:01:00-08:00');
    await new Promise((done) => setTimeout(done, 200));
    expect(card()?.kind).toBe('lunch');
    clock = new Date('2027-03-13T23:58:00-08:00');
    await show({ fieldId: '1' });
    await new Promise((done) => setTimeout(done, 200));
    expect(card()?.kind).toBe('technicalDelay');
    clock = new Date('2027-03-14T00:00:01-08:00');
    await vi.waitFor(() => expect(card()).toBeNull(), 10_000);
  });
});
