/**
 * The ready check's live parts: GET /api/readiness (scorer tablets here and
 * the backup) and the screens the live feed sees, by ?surface=.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCore, type RunningCore } from '../src/core.js';
import { screenFrom } from '../src/http.js';
import { Device } from './device.js';

/** The one admin code; every device signs in with it. */
const CODE = 'gw-admin-71x';
const TEAMS_CSV = ['number,displayName', ...Array.from({ length: 8 }, (_, i) => `${99901 + i},Fixture Team ${i + 1}`)].join('\n');
const EVENT_SETTINGS = {
  eventKey: 'shop-scrimmage',
  name: 'Shop scrimmage',
  shortName: 'Shop scrim',
  startDate: '2027-02-06',
  endDate: '2027-02-06',
  timeZone: 'America/Los_Angeles',
  programId: 'ftc',
  seasonPackId: 'demo-fictional-ftc',
  eventTier: 'standard',
  fieldSystemMode: 'allInOne',
  official: false,
  hostKind: 'groundworkInHouse',
  hostName: 'Groundwork Robotics',
  fields: [{ fieldId: '1', label: 'Field 1' }],
};

let root: string;
let core: RunningCore;
let desk: Device;
let red: Device;
const base = () => `http://127.0.0.1:${core.port}`;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'openarena-readiness-'));
  core = await startCore(
    {
      dataDir: join(root, 'data'),
      settingsDir: join(root, 'machine'),
      lan: false,
      surfacesDir: null,
      uiDir: null,
      host: '127.0.0.1',
      port: 0,
      eventKey: 'shop-scrimmage',
      program: 'ftc',
      version: 'test',
    },
    { loopbackIsDesk: false, defaultBackupDir: join(root, 'backups') },
  );
  const admin = new Device(base);
  expect((await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE })).status).toBe(200);
  expect((await admin.post('/api/event/settings', { settings: EVENT_SETTINGS })).status).toBe(200);
  expect((await admin.post('/api/wizard/finish')).status).toBe(200);
  expect((await admin.post('/api/teams/import', { csv: TEAMS_CSV })).body.imported).toBe(8);
  desk = new Device(base);
  expect((await desk.post('/api/session/sign-in', { role: 'desk', code: CODE })).status).toBe(200);
  red = new Device(base);
  expect((await red.post('/api/session/sign-in', { role: 'scorer', code: CODE })).status).toBe(200);
});

afterAll(async () => {
  await core?.close();
  rmSync(root, { recursive: true, force: true });
});

async function screensNow(): Promise<Array<{ kind: string; station: string | null; field: string | null }>> {
  const r = await desk.get('/api/desk');
  expect(r.status).toBe(200);
  return r.body.screens;
}

async function until(check: () => Promise<boolean>, ms = 1000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return check();
}

function openWs(query: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${core.port}/ws${query}`);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

describe('GET /api/readiness', () => {
  it('needs a session', async () => {
    expect((await new Device(base).get('/api/readiness')).status).toBe(401);
  });

  it('lists the scorer stations, none here yet, and the backup', async () => {
    const r = await desk.get('/api/readiness');
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.stations.map((s: { stationId: string }) => s.stationId)).toEqual(['red', 'blue', 'field']);
    expect(r.body.stations.every((s: { here: boolean }) => s.here === false)).toBe(true);
    expect(r.body.backup).not.toBeNull();
    expect(r.body.backup.lastOk).toBeNull();
  });

  it('marks a station here after its tablet checks in', async () => {
    expect((await red.post('/api/score/presence', { stationId: 'red' })).status).toBe(200);
    const r = await desk.get('/api/readiness');
    const by = Object.fromEntries(r.body.stations.map((s: { stationId: string; here: boolean }) => [s.stationId, s.here]));
    expect(by).toMatchObject({ red: true, blue: false });
  });
});

describe('screens on the live feed', () => {
  it('names a timer and forgets it after close', async () => {
    const ws = await openWs('?surface=timer&station=red1');
    expect(await until(async () => (await screensNow()).some((s) => s.kind === 'timer' && s.station === 'red1' && s.field === null))).toBe(true);
    ws.close();
    expect(await until(async () => !(await screensNow()).some((s) => s.kind === 'timer'))).toBe(true);
  });

  it('keeps unknown surfaces and odd stations out', async () => {
    const ws = await openWs(`?surface=${encodeURIComponent('<script>')}&station=${encodeURIComponent('../x')}`);
    const seen = await until(async () => (await screensNow()).some((s) => s.kind === 'other'));
    expect(seen).toBe(true);
    const other = (await screensNow()).find((s) => s.kind === 'other')!;
    expect(other.station).toBeNull();
    ws.close();
  });

  it("leaves the desk's projector preview out of the screens and the count", async () => {
    const real = await openWs('?surface=display&field=1');
    const preview = await openWs('?surface=display&field=1&preview=1');
    expect(await until(async () => (await screensNow()).filter((s) => s.kind === 'display').length === 1)).toBe(true);
    await new Promise((r) => setTimeout(r, 100));
    expect((await screensNow()).filter((s) => s.kind === 'display')).toHaveLength(1);
    const connected = (await desk.get('/api/desk')).body.health.screensConnected as number;
    preview.close();
    await new Promise((r) => setTimeout(r, 100));
    expect((await desk.get('/api/desk')).body.health.screensConnected).toBe(connected);
    real.close();
    expect(await until(async () => !(await screensNow()).some((s) => s.kind === 'display'))).toBe(true);
  });

  it('screenFrom takes the name of a screen, and nothing that is not one', () => {
    const name = (q: string) => screenFrom(new URL(`http://h/ws?surface=display&name=${q}`), undefined, new Date('2027-02-06T17:00:00Z')).name;
    expect([name('Gym%202'), name(''), name('%3Cb%3E'), name('x'.repeat(25))]).toEqual(['Gym 2', undefined, undefined, undefined]);
  });

  it('screenFrom strips the IPv4-mapped prefix', () => {
    const s = screenFrom(new URL('http://h/ws?surface=display&field=1'), '::ffff:10.0.0.9', new Date('2027-02-06T17:00:00Z'));
    expect(s).toMatchObject({ kind: 'display', field: '1', station: null, address: '10.0.0.9' });
  });
});
