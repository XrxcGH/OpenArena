import { X509Certificate } from 'node:crypto';
import fs, { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { says, type DeskInfo } from '@openarena/domain';
import { startCore, type RunningCore } from '../src/core.js';
import { publicState } from '../src/http.js';
import { LogWriteError } from '../src/log.js';
import { toPem } from '../src/desk/x509.js';
import { matchRoute, ROUTES } from '../src/routes.js';
import { logged } from './logged.js';

import { LIBRARY_SAYS } from '../src/desk/library.js';

const ADMIN = 'Kestrel-Harbor-42';

let dir: string;
let core: RunningCore;
let cookie = '';

const config = () => ({
  dataDir: join(dir, 'events', 'default'),
  settingsDir: join(dir, 'machine'),
  surfacesDir: null,
  uiDir: null,
  host: '127.0.0.1',
  port: 0,
  eventKey: 'unconfigured',
  program: 'ftc',
  version: 'test',
  lan: false,
});

async function call(path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any; setCookie: string | null }> {
  const res = await fetch(`http://127.0.0.1:${core.port}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const setCookie = res.headers.get('set-cookie');
  return { status: res.status, json: await res.json().catch(() => null), setCookie };
}

function keepSession(setCookie: string | null): void {
  const m = /fs_session=([^;]+)/.exec(setCookie ?? '');
  if (m) cookie = `fs_session=${m[1]}`;
}

const desk = async (): Promise<DeskInfo> => (await call('/api/desk')).json as DeskInfo;

const SETTINGS = {
  hostKind: 'groundworkInHouse',
  official: false,
  programId: 'ftc',
  seasonPackId: 'demo-fictional-ftc',
  fieldSystemMode: 'allInOne',
  name: 'Shop Scrimmage 1',
  eventKey: 'shop-scrimmage-1',
  shortName: 'Scrimmage 1',
  startDate: '2027-01-16',
  endDate: '2027-01-16',
  timeZone: 'America/Los_Angeles',
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'openarena-desk-'));
  core = await startCore(config());
});

afterAll(async () => {
  await core.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('route allowlist', () => {
  it('lists every desk route with a role', () => {
    for (const path of ['/api/desk', '/api/session', '/api/event/mode', '/api/emergency/raise', '/api/settings/experimental']) {
      expect(ROUTES.some((r) => r.path === path)).toBe(true);
    }
    expect(matchRoute('POST', '/api/event/mode')?.loopbackOnly).toBe(true);
    expect(matchRoute('POST', '/api/session')?.role).toBe('viewer');
  });
});

describe('first-run wizard', () => {
  it('ships with no code set and asks for the wizard', async () => {
    const d = await desk();
    expect(d.wizard.needed).toBe(true);
    expect(d.wizard.missing).toContain('Set the admin code.');
    expect(d.adminCode).toEqual({ set: false, isDefault: false });
    const r = await call('/api/event/settings', { settings: { name: 'x' } });
    expect(r.status).toBe(409);
    expect(r.json.says).toBe('Set the admin code first. The admin code is step 1 of the first-run wizard.');
  });

  it('refuses weak or mismatched admin codes', async () => {
    expect((await call('/api/wizard/admin-code', { code: '202', confirm: '202' })).json.says).toMatch(/at least 4 characters/);
    expect((await call('/api/wizard/admin-code', { code: '12345678', confirm: '12345678' })).json.says).toMatch(/straight run/);
    expect((await call('/api/wizard/admin-code', { code: ADMIN, confirm: 'other' })).json.says).toMatch(/do not match/);
  });

  it('sets the admin code once and signs this computer in as admin', async () => {
    const r = await call('/api/wizard/admin-code', { code: ADMIN, confirm: ADMIN });
    expect(r.status).toBe(200);
    keepSession(r.setCookie);
    expect(r.setCookie).toMatch(/HttpOnly/);
    expect(r.setCookie).toMatch(/SameSite=Lax/);
    expect((await call('/api/wizard/admin-code', { code: ADMIN, confirm: ADMIN })).status).toBe(409);
    const d = await desk();
    expect(d.session?.role).toBe('admin');
    // No code value is ever stored in the clear.
    expect(readFileSync(join(dir, 'machine', 'codes.json'), 'utf8')).not.toContain(ADMIN);
  });

  it('refuses all-in-one at an official event with the catalog sentence', async () => {
    const r = await call('/api/event/settings', { settings: { official: true, fieldSystemMode: 'allInOne' } });
    expect(r.status).toBe(400);
    expect(r.json.says).toBe('All-in-one mode is off at official events, because the official field system is the scorer there. Use linked mode.');
  });

  it('cannot finish until every step is done, then finishes', async () => {
    expect((await call('/api/wizard/finish', {})).status).toBe(400);
    const saved = await call('/api/event/settings', { settings: SETTINGS });
    expect(saved.status).toBe(200);
    const d = await desk();
    expect(d.wizard.missing).toEqual([]);
    const fin = await call('/api/wizard/finish', {});
    expect(fin.status).toBe(200);
    expect(fin.json.restartNeeded).toBe(true);
    expect((await desk()).wizard.needed).toBe(false);
  });

  it('opens the event stream and records the mode after the restart', async () => {
    await core.close();
    core = await startCore(config());
    expect(core.log.stream).toBe('openarena:shop-scrimmage-1');
    expect(core.state().mode.fieldMode).toBe('allInOne');
    const types = core.log.events.map((e) => e.type);
    expect(types).toContain('event.mode.set');
    expect(types).toContain('desk.mode.changed');
    // The admin session survives the restart.
    expect((await desk()).session?.role).toBe('admin');
  });

  it('locks the event key and the mode against plain edits after the wizard', async () => {
    expect((await call('/api/event/settings', { settings: { eventKey: 'other' } })).json.says).toMatch(/event key cannot change/);
    expect((await call('/api/event/settings', { settings: { fieldSystemMode: 'linked' } })).json.says).toMatch(/Switch mode/);
    expect((await call('/api/event/settings', { settings: { shortName: 'Way too long a name' } })).json.says).toMatch(/at most 12 characters/);
    expect((await call('/api/event/settings', { settings: { robotControl: 'on' } })).json.says).toMatch(/Settings page/);
  });

  it("lets the host turn the screens' software credit off and on", async () => {
    expect(publicState(core.state()).display).toEqual({ credit: true, theme: 'iris' });
    expect((await call('/api/event/settings', { settings: { groundworkCredit: 'no' } })).json.says).toBe('The credit on screens is on or off.');
    expect((await call('/api/event/settings', { settings: { groundworkCredit: false } })).status).toBe(200);
    expect(core.events.event?.groundworkCredit).toBe(false);
    // The setting reaches the log the screens read, and the public state they load.
    expect(core.state().event.settings?.groundworkCredit).toBe(false);
    expect(publicState(core.state()).display).toEqual({ credit: false, theme: 'iris' });
    expect((await call('/api/event/settings', { settings: { groundworkCredit: true } })).status).toBe(200);
    expect(publicState(core.state()).display).toEqual({ credit: true, theme: 'iris' });
  });

  it('lets the host pick the Graphite event theme for the screens', async () => {
    expect(publicState(core.state()).display.theme).toBe('iris');
    expect((await call('/api/event/settings', { settings: { eventTheme: 'purple' } })).json.says).toBe('The event theme is Iris or Graphite.');
    expect((await call('/api/event/settings', { settings: { eventTheme: 'graphite' } })).status).toBe(200);
    expect(core.events.event?.eventTheme).toBe('graphite');
    expect(publicState(core.state()).display.theme).toBe('graphite');
    expect((await call('/api/event/settings', { settings: { eventTheme: 'iris' } })).status).toBe(200);
    expect(publicState(core.state()).display.theme).toBe('iris');
  });
});

describe('field system mode switch', () => {
  const base = { program: 'ftc', eventKey: 'shop-scrimmage-1', source: 'openarena', confidence: 'authoritative' as const, visibility: 'public' as const };
  const sides = [
    { id: 'red', teams: ['99901', '99902'] },
    { id: 'blue', teams: ['99903', '99904'] },
  ];

  it('needs the admin code typed again', async () => {
    const r = await call('/api/event/mode', { mode: 'linked', fieldSystem: 'ftclive', reason: 'Field system arrived' });
    expect(r.status).toBe(403);
    expect(r.json.says).toBe('This change needs the admin code. Type the admin code and try again.');
  });

  it('is refused while a match is loaded, naming the match', async () => {
    core.append({ ...base, type: 'match.scheduled', data: { matchKey: 'Q1', level: 'qualification', number: 1, fieldId: 'field1', scheduledStart: '2027-01-16T10:00:00.000-08:00', sides } });
    core.append({ ...base, type: 'match.loaded', data: { matchKey: 'Q1', fieldId: 'field1', sides, isReplay: false } });
    const r = await call('/api/event/mode', { mode: 'linked', fieldSystem: 'ftclive', reason: 'Field system arrived', adminCode: ADMIN });
    expect(r.status).toBe(409);
    expect(r.json.says).toMatch(/match Q1 is loaded/);
    core.append({ ...base, type: 'match.unloaded', data: { matchKey: 'Q1' } });
  });

  it('says only part was saved when the disk fails halfway through a switch, and finishes when it is sent again', async () => {
    const real = core.log.queue.bind(core.log);
    core.log.queue = ((input: Parameters<typeof real>[0]) => {
      if (input.type === 'desk.mode.changed') throw new LogWriteError('log.writeFailed', new Error('no space left on device'));
      return real(input);
    }) as typeof core.log.queue;
    const body = { mode: 'linked', fieldSystem: 'ftclive', reason: 'Field system arrived', adminCode: ADMIN };
    const half = await call('/api/event/mode', body);
    core.log.queue = real;
    expect(half.status).toBe(500);
    expect(half.json.says).toBe('OpenArena saved only part of this. Free disk space or check the drive, then try again.');
    expect((await call('/api/event/mode', body)).status).toBe(200);
    expect(core.events.event?.fieldSystemMode).toBe('linked');
    expect((await call('/api/event/mode', { mode: 'allInOne', reason: 'Back to scrimmage', adminCode: ADMIN })).status).toBe(200);
  });

  it('switches between matches and writes the shared and audit events', async () => {
    const before = core.log.lastSeq;
    const r = await call('/api/event/mode', { mode: 'linked', fieldSystem: 'ftclive', reason: 'Field system arrived', adminCode: ADMIN });
    expect(r.status).toBe(200);
    const added = core.log.events.filter((e) => e.seq > before);
    // The saved settings follow the mode into the log, where scoring reads them.
    expect(added.map((e) => e.type)).toEqual(['event.mode.set', 'desk.mode.changed', 'desk.event.set']);
    expect(added[0]!.data).toMatchObject({ fieldMode: 'linked', previous: 'allInOne', fieldSystem: 'ftclive', reason: 'Field system arrived' });
    expect(added[1]!.visibility).toBe('private');
    expect(core.state().mode.fieldMode).toBe('linked');
    expect(core.events.event?.fieldSystemMode).toBe('linked');
    const back = await call('/api/event/mode', { mode: 'allInOne', reason: 'Back to scrimmage', adminCode: ADMIN });
    expect(back.status).toBe(200);
  });
});

describe('teams', () => {
  it('refuses unknown CSV columns by name', async () => {
    const r = await call('/api/teams/import', { csv: 'number,displayName,coachEmail\n99901,Gear Heads,x' });
    expect(r.status).toBe(400);
    expect(r.json.says).toMatch(/"coachEmail"/);
  });

  it('checks team numbers against the program rule', async () => {
    const r = await call('/api/teams/import', { csv: 'number,displayName\n012,Bad\n99901,Gear Heads' });
    expect(r.json.says).toMatch(/Line 2: An FTC team number is 1 to 5 digits/);
  });

  it('imports and saves teams with team-level fields only', async () => {
    // Q1 above is published with 99901 to 99904, so a list without 99902 to 99904 is refused, naming them.
    const short = await call('/api/teams/import', { csv: 'number,displayName\n99901,Gear Heads' });
    expect(short.status).toBe(409);
    expect(short.json.says).toMatch(/Teams 99902, 99903, 99904 are in the published schedule/);
    const one = await call('/api/teams/import', { csv: 'number,displayName\n99901,Gear Heads\n99902,Sprocket\n99903,Third Team' });
    expect(one.json.says).toMatch(/Team 99904 is in the published schedule but not in this list\. Keep it in the list\. To take it out of its remaining matches, use Withdraw a team on Schedule\./);
    const r = await call('/api/teams/import', { csv: 'number,displayName,shortName,city\n99902,"Sprocket, Inc.",Sprocket,Springfield\n99901,Gear Heads,Gears,Shelbyville\n99903,Third Team,Third,\n99904,Fourth Team,Fourth,' });
    expect(r.status).toBe(200);
    expect(r.json.teams.map((t: { number: string }) => t.number)).toEqual(['99901', '99902', '99903', '99904']);
    expect(r.json.teams[1].displayName).toBe('Sprocket, Inc.');
    // A list with fewer columns changes only those.
    const say = await call('/api/teams/import', { csv: 'Number,Say it as\n99902,Sprock it' });
    expect(say.json.teams[1]).toMatchObject({ displayName: 'Sprocket, Inc.', shortName: 'Sprocket', city: 'Springfield', pronunciation: 'Sprock it' });
    const clear = await call('/api/teams/import', { csv: 'Number,City\n99902,' });
    expect(clear.json.teams[1]).toMatchObject({ displayName: 'Sprocket, Inc.', city: '' });
    const dup = await call('/api/teams/save', { teams: [{ number: '99901' }, { number: '99901' }] });
    expect(dup.json.says).toMatch(/more than once/);
  });

  it('changes only the columns in the file, and never empties the list (12-10, 12-17)', async () => {
    const { teams } = await desk();
    const full = { ...teams[0]!, pronunciation: 'GEAR heds', city: 'Shelbyville', pitLocation: 'A1', notes: 'Asks for a quiet pit' };
    expect((await call('/api/teams/save', { teams: [full, ...teams.slice(1)] })).status).toBe(200);
    const r = await call('/api/teams/import', { csv: 'Number;Display Name\n99901;Gear Heads, Two' });
    expect(r.json.teams[0]).toEqual({ ...full, displayName: 'Gear Heads, Two' });
    expect((await call('/api/teams/import', { csv: 'number,city\n99901,\n' })).json.teams[0]).toMatchObject({ city: '', pitLocation: 'A1' });
    const none = await call('/api/teams/import', { csv: 'number,displayName\n', replace: true });
    expect([none.status, none.json.says]).toEqual([400, 'The file names the columns and has no teams, so nothing was imported.']);
    expect((await call('/api/teams/save', { teams })).status).toBe(200);
  });

  it('never lets a list from an older page drop what another desk saved', async () => {
    const page = await desk();
    const renamed = page.teams.map((t) => (t.number === '99901' ? { ...t, displayName: 'Renamed' } : t));
    const first = await call('/api/teams/save', { teams: [...renamed, { number: '99909', displayName: 'Late Team' }], version: page.teamsVersion });
    expect(first.status, JSON.stringify(first.json)).toBe(200);
    const older = page.teams.map((t) => (t.number === '99902' ? { ...t, pitLocation: 'B7' } : t));
    const second = await call('/api/teams/save', { teams: older, version: page.teamsVersion });
    expect(second).toMatchObject({ status: 409, json: { code: 'teamsChanged', says: expect.stringContaining('changed the team list') } });
    const now = await desk();
    expect(now.teams.map((t) => t.displayName)).toEqual(['Renamed', 'Sprocket, Inc.', 'Third Team', 'Fourth Team', 'Late Team']);
    expect(now.teamsVersion).not.toBe(page.teamsVersion);
    expect(first.json.version).toBe(now.teamsVersion);
    // The same save sent again, because its answer was lost, is not another desk.
    expect((await call('/api/teams/save', { teams: [...renamed, { number: '99909', displayName: 'Late Team' }], version: page.teamsVersion })).status).toBe(200);
    expect((await call('/api/teams/save', { teams: page.teams, version: now.teamsVersion })).status).toBe(200);
    expect((await desk()).teamsVersion).toBe(page.teamsVersion);
  });

  it('takes a team list far over 16 KB from a signed-in desk', async () => {
    // The list as it is, padded with empty lines, so that nothing changes.
    const list = core.events.teams.map((t) => `${t.number},"${t.displayName}"`);
    const r = await call('/api/teams/import', { csv: ['number,displayName', ...list].join('\n') + '\n,'.repeat(20_000) });
    expect(r.status).toBe(200);
  });
});

describe('roles and the admin code', () => {
  it('changes the admin code only with the current one, and keeps this device signed in', async () => {
    const next = 'Marigold-77';
    expect((await call('/api/codes/change', { code: next, confirm: next })).status).toBe(403);
    expect((await call('/api/codes/change', { code: next, confirm: next, adminCode: 'not-it' })).status).toBe(403);
    expect((await call('/api/codes/change', { code: next, confirm: 'other', adminCode: ADMIN })).json.says).toMatch(/do not match/);
    expect((await call('/api/codes/change', { code: '0000', confirm: '0000', adminCode: ADMIN })).status).toBe(400);
    expect((await call('/api/codes/change', { code: next, confirm: next, adminCode: ADMIN })).status).toBe(200);
    expect((await desk()).session?.role).toBe('admin');
    expect((await call('/api/codes/change', { code: ADMIN, confirm: ADMIN, adminCode: next })).status).toBe(200);
    // The old route that set a code for each role is gone.
    expect((await call('/api/codes/set', { role: 'desk', code: next, confirm: next, adminCode: ADMIN })).status).toBe(404);
  });

  it('refuses a code in the address and a cross-site POST', async () => {
    expect((await call('/api/session?code=2027', { role: 'desk' })).json.says).toBe('Codes are never accepted in an address or a header. Sign in on the sign-in page.');
    expect((await call('/api/session', { role: 'desk', code: ADMIN }, { Origin: 'http://evil.example' })).status).toBe(403);
  });

  it('refuses QR sign-in for the admin code', async () => {
    expect((await call('/api/session', { role: 'admin', code: ADMIN, viaQr: true })).json.says).toMatch(/never offered for Admin or Field lead/);
  });

  it('signs out one role and keeps the rest', async () => {
    const own = async (path: string, body: unknown, c: string) => {
      const res = await fetch(`http://127.0.0.1:${core.port}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(c ? { Cookie: c } : {}) }, body: JSON.stringify(body) });
      return { status: res.status, json: (await res.json()) as any, setCookie: res.headers.get('set-cookie') };
    };
    expect((await own('/api/session/end', { role: 'desk' }, '')).json.says).toBe('This device is not signed in.');
    const first = await own('/api/session', { role: 'desk', code: ADMIN }, '');
    expect(first.status).toBe(200);
    const mine = /fs_session=[^;]+/.exec(first.setCookie ?? '')![0];
    expect((await own('/api/session', { role: 'admin', code: ADMIN }, mine)).status).toBe(200);
    const out = await own('/api/session/end', { role: 'admin' }, mine);
    expect(out.status).toBe(200);
    expect(out.json).toMatchObject({ ok: true, roles: ['desk'], says: 'Signed out as Admin.' });
    expect(out.setCookie ?? '').not.toMatch(/fs_session=;/);
    const last = await own('/api/session/end', { role: 'desk' }, mine);
    expect(last.json.roles).toEqual(['desk']);
    expect(last.setCookie).toMatch(/fs_session=;/);
  });
});

describe('emergency banner', () => {
  it('raises a banner that was sent more than once one time, also after it was cleared, and never one that was taken back', async () => {
    const raise = (press: string, more: object = {}) => call('/api/emergency/raise', { kind: 'evacuate', confirm: true, press, ...more });
    const count = () => logged(core).filter((e) => e.type === 'emergency.raised').length;
    const before = count();
    for (let i = 0; i < 3; i += 1) expect((await raise('a')).json).toMatchObject({ ok: true });
    expect(count()).toBe(before + 1);
    await call('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId });
    expect((await raise('a')).json).toMatchObject({ ok: true, over: true });
    expect(core.state().alerts.emergency).toBeNull();
    // Taken back before a copy arrives, and after it.
    expect((await call('/api/emergency/raise', { takeBack: ['b'] })).json).toMatchObject({ ok: true, up: false });
    await raise('b');
    expect(core.state().alerts.emergency).toBeNull();
    await raise('c');
    expect((await call('/api/emergency/raise', { takeBack: ['c'] })).json).toMatchObject({ ok: true, up: false });
    expect(core.state().alerts.emergency).toBeNull();
    // A banner somebody else raised meanwhile stays.
    await raise('d');
    await call('/api/emergency/raise', { kind: 'medical', confirm: true });
    expect((await call('/api/emergency/raise', { takeBack: ['d'] })).json).toMatchObject({ ok: true, up: true });
    expect(core.state().alerts.emergency?.kind).toBe('medical');
    // One that was changed on its way never comes up after the new one.
    await raise('f', { instead: ['e'], kind: 'shelter' });
    await raise('e');
    expect(core.state().alerts.emergency?.kind).toBe('shelter');
    // Taking a change back leaves the banner that was up before it, with no moment without one.
    const clears = () => logged(core).filter((e) => e.type === 'emergency.cleared').length;
    const cleared = clears();
    await raise('g', { kind: 'hold' });
    await raise('h', { kind: 'medical', instead: ['g'] });
    expect((await call('/api/emergency/raise', { takeBack: ['h', 'g'] })).json).toMatchObject({ ok: true, up: true });
    expect(core.state().alerts.emergency?.kind).toBe('shelter');
    expect(clears()).toBe(cleared);
    await call('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId });
  });
  it('brings no banner back that was itself taken back', async () => {
    const raise = (press: string, kind: string) => call('/api/emergency/raise', { kind, confirm: true, press });
    const takeBack = async (id: string) => (await call('/api/emergency/raise', { takeBack: [id] })).json;
    await raise('two-1', 'evacuate');
    await raise('two-2', 'medical');
    expect(await takeBack('two-1')).toMatchObject({ ok: true, up: true });
    expect(await takeBack('two-2')).toMatchObject({ ok: true, up: false });
    expect(core.state().alerts.emergency).toBeNull();
    // Also the other way round, where the first one came up again before it was taken back.
    await raise('two-3', 'evacuate');
    await raise('two-4', 'medical');
    await takeBack('two-4');
    expect(core.state().alerts.emergency?.kind).toBe('evacuate');
    expect(await takeBack('two-3')).toMatchObject({ ok: true, up: false });
    expect(core.state().alerts.emergency).toBeNull();
  });
  it('knows a banner that was sent before a restart', async () => {
    const send = (body: object) => call('/api/emergency/raise', body);
    const evacuate = { kind: 'evacuate', confirm: true };
    await send({ ...evacuate, press: 'before-1' });
    await core.close();
    core = await startCore(config());
    expect((await send({ takeBack: ['before-1'] })).json).toMatchObject({ ok: true, up: false });
    expect(core.state().alerts.emergency).toBeNull();
    await send({ ...evacuate, press: 'before-2' });
    await core.close();
    core = await startCore(config());
    await call('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId });
    expect((await send({ ...evacuate, press: 'before-2' })).json).toMatchObject({ ok: true, over: true });
    expect(core.state().alerts.emergency).toBeNull();
  });
  it('needs a confirm, then latches on every surface until cleared', async () => {
    expect((await call('/api/emergency/raise', { kind: 'hold' })).status).toBe(400);
    const r = await call('/api/emergency/raise', { kind: 'hold', confirm: true });
    expect(r.status).toBe(200);
    expect(core.state().alerts.emergency).toMatchObject({ kind: 'hold', message: 'Matches are on hold. Please stay where you are.' });
    const last = logged(core).at(-1)!;
    expect(last.type).toBe('emergency.raised');
    expect(last.visibility).toBe('public');
    expect((await call('/api/emergency/raise', { kind: 'custom', message: 'x'.repeat(101), confirm: true })).json.says).toMatch(/at most 100 characters/);
    expect((await call('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId })).status).toBe(200);
    expect(core.state().alerts.emergency).toBeNull();
    expect((await call('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId })).json.says).toBe('No emergency banner is up.');
  });

  it('clears only the banner it names, never a newer one', async () => {
    const up = () => core.state().alerts.emergency;
    const raise = async (kind: string) => expect((await call('/api/emergency/raise', { kind, confirm: true })).status).toBe(200);
    await raise('hold');
    const hold = up()!.eventId;
    await raise('evacuate');
    // The clear of HOLD arrives late, or comes from a page that names nothing.
    for (const id of [hold, undefined]) {
      const r = await call('/api/emergency/clear', { confirm: true, id });
      expect(r.status).toBe(409);
      expect(r.json.says).toContain('Another emergency banner is up now, so nothing was cleared.');
      expect(up()?.kind).toBe('evacuate');
    }
    expect((await call('/api/emergency/clear', { confirm: true, id: up()!.eventId })).status).toBe(200);
    expect(up()).toBeNull();
  });

  it('names the shelter place only in a storm, and only when one is typed', async () => {
    const raise = async (body: object) => {
      expect((await call('/api/emergency/raise', { confirm: true, kind: 'shelter', ...body })).status).toBe(200);
      return core.state().alerts.emergency!;
    };
    const stay = 'Stay inside. Follow staff directions.';
    expect(await raise({ storm: true })).toMatchObject({ message: stay });
    expect((await call('/api/event/settings', { settings: { shelterPlace: 'x'.repeat(41) } })).status).toBe(400);
    expect((await call('/api/event/settings', { settings: { shelterPlace: 'East hallway' } })).status).toBe(200);
    expect(await raise({ storm: true, message: stay })).toMatchObject({ message: 'East hallway', place: 'East hallway' });
    // A page that still knows the place from before: the plate says the one typed now, and a text of the desk's own stays.
    expect(await raise({ storm: true, place: 'Gym', message: 'Gym' })).toMatchObject({ message: 'East hallway', place: 'East hallway' });
    expect(await raise({ storm: true, place: 'Gym', message: 'Walk to the hallway.' })).toMatchObject({ message: 'Walk to the hallway.', place: 'East hallway' });
    expect(await raise({})).toMatchObject({ message: stay });
    expect(await raise({})).not.toHaveProperty('place');
    expect(await raise({ kind: 'hold', storm: true })).not.toHaveProperty('place');
    await raise({ storm: true, press: 'storm-1' });
    await raise({ kind: 'hold', press: 'storm-2' });
    // Taking the newer one back brings the storm back with its place.
    await call('/api/emergency/raise', { takeBack: ['storm-2'] });
    expect(core.state().alerts.emergency).toMatchObject({ kind: 'shelter', place: 'East hallway' });
    // The place was removed: no old place on the plate, and the desk hears that nobody typed one.
    expect((await call('/api/event/settings', { settings: { shelterPlace: '' } })).status).toBe(200);
    const bare = await call('/api/emergency/raise', { confirm: true, kind: 'shelter', storm: true, place: 'East hallway', message: 'East hallway' });
    expect(bare.json).toMatchObject({ ok: true, noPlace: true });
    expect(core.state().alerts.emergency).toMatchObject({ message: stay });
    expect(core.state().alerts.emergency).not.toHaveProperty('place');
    // A second copy of a press is answered with the place on the banner that is up, also when that was typed or removed since.
    const storm = { confirm: true, kind: 'shelter', storm: true };
    expect((await call('/api/emergency/raise', { ...storm, press: 'storm-3' })).json).toMatchObject({ noPlace: true });
    expect((await call('/api/event/settings', { settings: { shelterPlace: 'Gym' } })).status).toBe(200);
    expect((await call('/api/emergency/raise', { ...storm, press: 'storm-3' })).json).toMatchObject({ noPlace: true });
    expect((await call('/api/emergency/raise', { ...storm, press: 'storm-4' })).json).not.toHaveProperty('noPlace');
    expect((await call('/api/event/settings', { settings: { shelterPlace: '' } })).status).toBe(200);
    expect((await call('/api/emergency/raise', { ...storm, press: 'storm-4' })).json).not.toHaveProperty('noPlace');
    expect(core.state().alerts.emergency).toMatchObject({ place: 'Gym' });
    expect((await call('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency!.eventId })).status).toBe(200);
  });

  it('shows and clears a status card', async () => {
    expect((await call('/api/status-card', { kind: 'fieldReset', message: 'Field reset', returnAt: '2027-01-16T10:05:00-08:00' })).status).toBe(200);
    expect(core.state().alerts.statusCard?.kind).toBe('fieldReset');
    await call('/api/status-card', { kind: 'cleared' });
    expect(core.state().alerts.statusCard).toBeNull();
  });
});

describe('network settings', () => {
  it('refuses reserved ports and addresses not on this computer', async () => {
    expect((await call('/api/settings/network', { bindings: [], port: 8080 })).json.says).toMatch(/belongs to a system OpenArena meets/);
    expect((await call('/api/settings/network', { bindings: [{ address: '203.0.113.9', category: 'production' }], port: 8720 })).json.says).toMatch(/not a network on this computer/);
  });

  it('saves this-computer-only and says a restart is needed', async () => {
    const r = await call('/api/settings/network', { bindings: [], port: 8722 });
    expect(r.status).toBe(200);
    expect(r.json.restartNeeded).toBe(true);
    const d = await desk();
    expect(d.lan.restartNeeded).toBe(true);
    expect(d.lan.restartReasons).toEqual(['port']);
  });

  it('stamps nothing when a save changes nothing', async () => {
    const before = core.machine.settings.networkChangedAt;
    const r = await call('/api/settings/network', { bindings: [], port: 8722 });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ restartNeeded: false, says: 'Nothing changed.' });
    expect(core.machine.settings.networkChangedAt).toBe(before);
  });
});

describe('event log health', () => {
  const input = { program: 'ftc', eventKey: 'shop-scrimmage-1', source: 'openarena' as const, confidence: 'authoritative' as const, visibility: 'private' as const, type: 'desk.config.changed', data: { section: 'test', byRole: 'admin' }, by: 'admin' };

  it('says the log is not writing after a disk error, and writing again after the next good append', async () => {
    expect((await desk()).health.logOk).toBe(true);
    const { fsync } = fs;
    let failed = false;
    fs.fsync = ((fd: number, done: (err: Error | null) => void) => {
      if (failed) return fsync(fd, done);
      failed = true;
      setImmediate(done, Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }));
    }) as unknown as typeof fsync;
    syncBuiltinESMExports();
    try {
      const { lastSeq } = core.state().meta;
      core.append(input);
      await expect(core.saved()).rejects.toThrow(says('log.writeFailed'));
      expect(core.state().meta.lastSeq).toBe(lastSeq);
    } finally {
      fs.fsync = fsync;
      syncBuiltinESMExports();
    }
    expect((await desk()).health.logOk).toBe(false);
    core.append(input);
    await core.saved();
    expect((await desk()).health.logOk).toBe(true);
  });

  it('does not count a refused event as a disk failure', async () => {
    expect(() => core.append({ ...input, type: 'made.up', data: {} })).toThrow();
    expect((await desk()).health.logOk).toBe(true);
  });
});

describe('experimental FTC robot control switch', () => {
  it('is off by default and turns on only with the acknowledgement and the admin code', async () => {
    expect((await desk()).app.experimental.ftcRobotControlUnverified).toBe(false);
    expect((await call('/api/settings/experimental', { ftcRobotControlUnverified: true, adminCode: ADMIN })).json.says).toMatch(/unverified/);
    expect((await call('/api/settings/experimental', { ftcRobotControlUnverified: true, acknowledgeUnverified: true })).status).toBe(403);
    expect((await call('/api/settings/experimental', { ftcRobotControlUnverified: true, acknowledgeUnverified: true, adminCode: ADMIN })).status).toBe(200);
    expect((await desk()).app.experimental.ftcRobotControlUnverified).toBe(true);
    expect((await call('/api/settings/experimental', { ftcRobotControlUnverified: false })).status).toBe(200);
  });
});

describe('LAN serving over local TLS', () => {
  it('serves a picked address over HTTPS that a device trusting the local authority can open', async () => {
    const lanDir = mkdtempSync(join(tmpdir(), 'openarena-lan-'));
    const lanCore = await startCore(
      { ...config(), dataDir: join(lanDir, 'events', 'default'), settingsDir: join(lanDir, 'machine'), lan: true },
      { lanHooks: { interfaces: () => [{ name: 'test', address: '127.0.0.2', looksLikeField: false }], teamTools: () => [] } },
    );
    try {
      await lanCore.machine.update({ bindings: [{ address: '127.0.0.1', category: 'production' }, { address: '127.0.0.2', category: 'production' }] });
      await lanCore.close();
      const again = await startCore(
        { ...config(), dataDir: join(lanDir, 'events', 'default'), settingsDir: join(lanDir, 'machine'), lan: true },
        { lanHooks: { interfaces: () => [{ name: 'test', address: '127.0.0.2', looksLikeField: false }], teamTools: () => [] } },
      );
      try {
        const lan = again.lan();
        expect(lan.endpoints[0]).toMatchObject({ address: '127.0.0.2', listening: true, problem: null });
        const body = await new Promise<string>((resolve, reject) => {
          const req = request({ host: '127.0.0.2', port: again.port, path: '/api/health', ca: toPem(lan.tls!.caDer) }, (res) => {
            let s = '';
            res.on('data', (d) => (s += d));
            res.on('end', () => resolve(s));
          });
          req.on('error', reject);
          req.end();
        });
        expect(JSON.parse(body)).toMatchObject({ ok: true });
        // The download and the fingerprint on screen are the root, and the server sends the working authority with its own certificate.
        const downloaded = Buffer.from(await (await fetch(`http://127.0.0.1:${again.port}/cert/openarena-local-ca.cer`)).arrayBuffer());
        const shown = ((await (await fetch(`http://127.0.0.1:${again.port}/api/desk`)).json()) as DeskInfo).lan.tls;
        expect(new X509Certificate(downloaded).fingerprint256).toBe(shown.caFingerprint);
        expect(shown.authorityName).toMatch(/^OpenArena local root/);
        expect(shown.refused).toEqual([]);
        expect(lan.tls!.certPem.match(/BEGIN CERTIFICATE/g)).toHaveLength(2);
        // A device that takes the certificate is noted, so a later start keeps this authority.
        const replaced = join(lanDir, 'machine', 'tls', 'ca-replaced.json');
        writeFileSync(replaced, JSON.stringify({ at: new Date().toISOString(), caFingerprint: lan.tls!.caFingerprint }));
        expect((await fetch(`http://127.0.0.1:${again.port}/cert/openarena-local-ca.cer`)).status).toBe(200);
        expect(JSON.parse(readFileSync(replaced, 'utf8'))).toMatchObject({ taken: true });
        expect((await fetch(`http://127.0.0.1:${again.port}/api/settings/devices-set-up`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(200);
        expect(JSON.parse(readFileSync(replaced, 'utf8'))).toMatchObject({ done: true });
        // The operator UI and setup routes never answer on the LAN.
        const status = await new Promise<number>((resolve, reject) => {
          const req = request({ host: '127.0.0.2', port: again.port, path: '/api/desk', ca: toPem(lan.tls!.caDer) }, (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          });
          req.on('error', reject);
          req.end();
        });
        expect(status).toBe(403);
      } finally {
        await again.close();
      }
    } finally {
      rmSync(lanDir, { recursive: true, force: true });
    }
  });

  it('does not serve the network while a team tool runs on this computer', async () => {
    const lanDir = mkdtempSync(join(tmpdir(), 'openarena-lan-'));
    try {
      const c1 = await startCore({ ...config(), dataDir: join(lanDir, 'e'), settingsDir: join(lanDir, 'm'), lan: false });
      await c1.machine.update({ bindings: [{ address: '127.0.0.2', category: 'production' }] });
      await c1.close();
      const c2 = await startCore({ ...config(), dataDir: join(lanDir, 'e'), settingsDir: join(lanDir, 'm'), lan: true }, { lanHooks: { interfaces: () => [{ name: 't', address: '127.0.0.2', looksLikeField: false }], teamTools: () => ['driverstation.exe'] } });
      expect(c2.lan().endpoints[0]).toMatchObject({ listening: false });
      expect(c2.lan().endpoints[0]!.problem).toMatch(/team tool is running/);
      // The Displays card says why; a restart would not change it, so no restart notice.
      const d = (await (await fetch(`http://127.0.0.1:${c2.port}/api/desk`)).json()) as DeskInfo;
      expect(d.lan.restartNeeded).toBe(false);
      await c2.close();
    } finally {
      rmSync(lanDir, { recursive: true, force: true });
    }
  });

  it('names only the network after a network save on a start that saved its own port', async () => {
    const lanDir = mkdtempSync(join(tmpdir(), 'openarena-lan-'));
    try {
      const c = await startCore({ ...config(), dataDir: join(lanDir, 'e'), settingsDir: join(lanDir, 'm'), portExplicit: true, savePort: true }, { lanHooks: { interfaces: () => [{ name: 't', address: '127.0.0.2', looksLikeField: false }] } });
      try {
        expect(c.machine.settings.port).toBe(c.port);
        const at = async (path: string, body?: unknown, cookieIn = '') => {
          const res = await fetch(`http://127.0.0.1:${c.port}${path}`, {
            method: body === undefined ? 'GET' : 'POST',
            headers: { 'Content-Type': 'application/json', ...(cookieIn ? { Cookie: cookieIn } : {}) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          });
          return { status: res.status, json: await res.json(), setCookie: res.headers.get('set-cookie') };
        };
        const signIn = await at('/api/wizard/admin-code', { code: ADMIN, confirm: ADMIN });
        const session = /fs_session=([^;]+)/.exec(signIn.setCookie ?? '')![0];
        // The save must land after the start stamp.
        await new Promise((r) => setTimeout(r, 5));
        const saved = await at('/api/settings/network', { bindings: [{ address: '127.0.0.2', category: 'production' }], port: c.port }, session);
        expect(saved.status).toBe(200);
        const d = (await at('/api/desk')).json as DeskInfo;
        expect(d.lan.restartReasons).toEqual(['network']);
      } finally {
        await c.close();
      }
    } finally {
      rmSync(lanDir, { recursive: true, force: true });
    }
  });

  it('offers the restart for a listed network that could not serve yet at start', async () => {
    const lanDir = mkdtempSync(join(tmpdir(), 'openarena-lan-'));
    try {
      const c1 = await startCore({ ...config(), dataDir: join(lanDir, 'e'), settingsDir: join(lanDir, 'm'), lan: false });
      await c1.machine.update({ bindings: [{ address: '127.0.0.1', category: 'production' }, { address: '203.0.113.9', category: 'production' }] });
      await c1.close();
      // The interface list names it, but the address cannot be bound (a network still coming up).
      const c2 = await startCore({ ...config(), dataDir: join(lanDir, 'e'), settingsDir: join(lanDir, 'm'), lan: true }, { lanHooks: { interfaces: () => [{ name: 't', address: '203.0.113.9', looksLikeField: false }], teamTools: () => [] } });
      try {
        expect(c2.lan().endpoints[0]).toMatchObject({ address: '203.0.113.9', listening: false, goneAtStart: true });
        const d = (await (await fetch(`http://127.0.0.1:${c2.port}/api/desk`)).json()) as DeskInfo;
        expect(d.lan.restartReasons).toEqual(['networkBack']);
      } finally {
        await c2.close();
      }
    } finally {
      rmSync(lanDir, { recursive: true, force: true });
    }
  });

  it('asks for no restart while a saved network is gone, and asks once it is back', async () => {
    const lanDir = mkdtempSync(join(tmpdir(), 'openarena-lan-'));
    try {
      const c1 = await startCore({ ...config(), dataDir: join(lanDir, 'e'), settingsDir: join(lanDir, 'm'), lan: false });
      await c1.machine.update({ bindings: [{ address: '127.0.0.1', category: 'production' }, { address: '127.0.0.3', category: 'production' }] });
      await c1.close();
      let ifaces: Array<{ name: string; address: string; looksLikeField: boolean }> = [];
      const c2 = await startCore({ ...config(), dataDir: join(lanDir, 'e'), settingsDir: join(lanDir, 'm'), lan: true }, { lanHooks: { interfaces: () => ifaces, teamTools: () => [] } });
      try {
        const info = async () => (await (await fetch(`http://127.0.0.1:${c2.port}/api/desk`)).json()) as DeskInfo;
        expect(c2.lan().endpoints[0]).toMatchObject({ address: '127.0.0.3', listening: false, goneAtStart: true });
        expect(c2.lan().endpoints[0]!.problem).toMatch(/not on this computer now/);
        let d = await info();
        expect(d.lan.restartNeeded).toBe(false);
        expect(d.lan.restartReasons).toEqual([]);
        ifaces = [{ name: 't', address: '127.0.0.3', looksLikeField: false }];
        d = await info();
        expect(d.lan.restartNeeded).toBe(true);
        expect(d.lan.restartReasons).toEqual(['networkBack']);
      } finally {
        await c2.close();
      }
    } finally {
      rmSync(lanDir, { recursive: true, force: true });
    }
  });
});

describe('desk trust, codes file, and staged restores', () => {
  const KEY = 'k'.repeat(43);
  type At = (path: string, body?: unknown, opts?: { cookie?: string; window?: boolean }) => Promise<{ status: number; json: any; setCookie: string | null }>;
  const at =
    (c: RunningCore): At =>
    async (path, body, opts = {}) => {
      const res = await fetch(`http://127.0.0.1:${c.port}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', ...(opts.cookie ? { Cookie: opts.cookie } : {}), ...(opts.window ? { 'x-openarena-desk': KEY } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: res.status, json: await res.json().catch(() => null), setCookie: res.headers.get('set-cookie') };
    };
  const cfg = (root: string) => ({ ...config(), dataDir: join(root, 'events', 'default'), settingsDir: join(root, 'machine') });

  it('makes only the OpenArena window the desk once browsers are not trusted, and never gates Emergency', async () => {
    const root = mkdtempSync(join(tmpdir(), 'openarena-trust-'));
    const c = await startCore(cfg(root), { deskWindowKey: KEY });
    try {
      const call = at(c);
      // Browsers on this computer are the desk by default in this build.
      expect((await call('/api/desk')).json.deskAccess).toMatchObject({ trusted: true, window: false, trustBrowsers: true, windowRequired: true });
      await c.machine.update({ trustBrowsersOnThisComputer: false });
      expect((await call('/api/wizard/admin-code', { code: ADMIN, confirm: ADMIN })).json.says).toBe('Set the admin code in the OpenArena window on this computer.');
      const set = await call('/api/wizard/admin-code', { code: ADMIN, confirm: ADMIN }, { window: true });
      expect(set.status).toBe(200);
      const admin = /fs_session=[^;]+/.exec(set.setCookie ?? '')![0];
      const card = await call('/api/status-card', { kind: 'lunch' });
      expect(card.status).toBe(401);
      expect(card.json.says).toMatch(/not the OpenArena window/);
      expect((await call('/api/status-card', { kind: 'cleared' }, { window: true })).status).toBe(200);
      // Emergency answers any plain browser on this computer.
      expect((await call('/api/emergency/raise', { confirm: true, kind: 'hold' })).status).toBe(200);
      expect((await call('/api/emergency/clear', { confirm: true, id: c.state().alerts.emergency?.eventId })).status).toBe(200);
      expect((await call('/api/desk')).json.deskAccess.trusted).toBe(false);
      expect((await call('/api/desk', undefined, { window: true })).json.deskAccess).toMatchObject({ trusted: true, window: true });
      expect((await call('/api/session')).json.roles).toEqual([]);
      // Without a session only the desk may send a large body. The window reaches the route, which then asks for the admin.
      const large = { csv: 'x'.repeat(40_000) };
      const refused = await call('/api/teams/import', large);
      expect([refused.status, refused.json.says]).toEqual([413, 'That request is too large, so nothing was changed. Send a smaller one, or sign in first.']);
      expect((await call('/api/teams/import', large, { window: true })).status).toBe(401);
      // OpenArena sets no key for its window, so this setting does nothing there, and no route says that it did.
      expect((await call('/api/settings/desk-trust', { trustBrowsersOnThisComputer: true, adminCode: ADMIN }, { cookie: admin })).status).toBe(404);
    } finally {
      await c.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails closed on a codes file it cannot read', async () => {
    const root = mkdtempSync(join(tmpdir(), 'openarena-codes-'));
    mkdirSync(join(root, 'machine'), { recursive: true });
    writeFileSync(join(root, 'machine', 'codes.json'), '{ not json');
    const c = await startCore(cfg(root));
    try {
      const call = at(c);
      const r = await call('/api/wizard/admin-code', { code: ADMIN, confirm: ADMIN });
      expect(r.status).toBe(409);
      expect(r.json.says).toMatch(/cannot read its codes file/);
      expect((await call('/api/desk')).json.accessFault).toMatch(/cannot read its codes file/);
      expect(c.log.events.some((e) => e.type === 'desk.config.changed' && (e.data as { section: string }).section === 'codesUnreadable')).toBe(true);
    } finally {
      await c.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('a spare computer that picks the USB folder before it restores leaves the event record there alone, and offers it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'openarena-spare-'));
    const usb = join(root, 'usb');
    const base = join(usb, 'openarena-backup-unconfigured');
    const signIn = async (c: RunningCore) => /fs_session=[^;]+/.exec((await at(c)('/api/wizard/admin-code', { code: ADMIN, confirm: ADMIN })).setCookie ?? '')![0];
    const old = await startCore(cfg(join(root, 'old')));
    for (let i = 0; i < 20; i += 1) old.append({ program: 'ftc', eventKey: 'unconfigured', source: 'openarena', confidence: 'authoritative', visibility: 'private', type: 'desk.config.changed', data: { section: 'test', byRole: 'admin' } });
    expect((await at(old)('/api/backup/location', { path: usb }, { cookie: await signIn(old) })).json).toMatchObject({ ok: true, firstBackup: { ok: true } });
    await old.close();
    const record = readFileSync(join(base, 'logs', 'openarena%3Aunconfigured.ndjson'), 'utf8');
    const spare = await startCore(cfg(join(root, 'spare')));
    try {
      const set = await at(spare)('/api/backup/location', { path: usb }, { cookie: await signIn(spare) });
      expect(set.json).toMatchObject({ ok: true, firstBackup: { ok: true } });
      expect(set.json.warnings.join(' ')).toContain('The folder openarena-backup-unconfigured already holds a different or longer event log');
      expect(readFileSync(join(base, 'logs', 'openarena%3Aunconfigured.ndjson'), 'utf8')).toBe(record);
      const b = (await at(spare)('/api/backup')).json;
      expect(b.kept).toMatchObject({ path: base, name: 'openarena-backup-unconfigured' });
      expect(b.lastBackup.ok).toBe(true);
    } finally {
      await spare.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('backs up to this computer by default, and stages a restore that runs only after its own button', async () => {
    const root = mkdtempSync(join(tmpdir(), 'openarena-restore-'));
    const opts = { defaultBackupDir: join(root, 'backups') };
    let c = await startCore(cfg(root), opts);
    try {
      let call = at(c);
      const set = await call('/api/wizard/admin-code', { code: ADMIN, confirm: ADMIN });
      const admin = /fs_session=[^;]+/.exec(set.setCookie ?? '')![0];
      const b = (await call('/api/backup')).json;
      expect(b.target).toMatchObject({ label: 'This computer', isDefault: true, sameDrive: true });
      expect(b.warnings[0]).toMatch(/on this computer only/);
      expect((await call('/api/backup/location', { path: join(root, 'events', 'default', 'usb') }, { cookie: admin })).status).toBe(422);
      expect((await call('/api/backup/now', {})).status).toBe(200);
      const from = join(root, 'backups', 'openarena-backup-unconfigured');
      const check = await call('/api/backup/restore/check', { path: from }, { cookie: admin });
      expect(check.json).toMatchObject({ ok: true, eventKey: 'unconfigured', otherEvent: null });
      expect(typeof check.json.throughSeq).toBe('number');
      expect((await call('/api/backup/restore', { path: from, adminCode: ADMIN }, { cookie: admin })).json.says).toBe('Confirm the restore in the dialog first.');
      expect((await call('/api/backup/restore', { path: from, confirm: true, adminCode: 'Wrong-Code-99' }, { cookie: admin })).status).toBe(403);
      expect((await call('/api/backup/restore', { path: from, confirm: true, adminCode: ADMIN }, { cookie: admin })).status).toBe(200);
      expect((await call('/api/backup')).json.staged).toMatchObject({ label: 'openarena-backup-unconfigured', armed: true });
      expect((await call('/api/backup/restore/cancel', {}, { cookie: admin })).json.says).toBe('The restore is cancelled. Nothing was changed.');
      expect((await call('/api/backup')).json.staged).toBeNull();

      // No other stop applies it: a crash, a supervisor kill, or an ordinary close and start with results in between.
      expect((await call('/api/backup/restore', { path: from, confirm: true, adminCode: ADMIN }, { cookie: admin })).status).toBe(200);
      await c.close();
      c = await startCore(cfg(root), opts);
      call = at(c);
      expect(c.log.events.some((e) => e.type === 'desk.backup.restored')).toBe(false);
      expect((await call('/api/backup')).json.staged).toMatchObject({ armed: true });
      await c.close(undefined, { operator: true });
      c = await startCore(cfg(root), { ...opts, requestRestart: () => undefined });
      call = at(c);
      expect((await call('/api/core/restart', {}, { cookie: admin })).status).toBe(200);
      await c.close(undefined, { operator: true });
      c = await startCore(cfg(root), opts);
      call = at(c);
      expect(c.log.events.some((e) => e.type === 'desk.backup.restored')).toBe(false);
      expect((await call('/api/backup')).json.staged).toMatchObject({ armed: true });

      // A restart to restore would take an emergency banner down, so it is refused, and a close applies nothing.
      await c.close();
      c = await startCore(cfg(root), { ...opts, requestRestart: () => undefined });
      call = at(c);
      expect((await call('/api/backup/restore', { path: from, confirm: true, adminCode: ADMIN }, { cookie: admin })).status).toBe(200);
      expect((await call('/api/emergency/raise', { confirm: true, kind: 'hold' })).status).toBe(200);
      const restart = await call('/api/core/restart', { restore: true }, { cookie: admin });
      expect([restart.status, restart.json.says]).toEqual([409, LIBRARY_SAYS.emergency]);
      const again = await call('/api/backup/restore', { path: from, confirm: true, adminCode: ADMIN }, { cookie: admin });
      expect([again.status, again.json.says]).toEqual([409, LIBRARY_SAYS.emergency]);
      await c.close(undefined, { operator: true });
      c = await startCore(cfg(root), opts);
      call = at(c);
      expect(c.log.events.some((e) => e.type === 'desk.backup.restored')).toBe(false);
      expect(c.state().alerts.emergency).not.toBeNull();
      expect((await call('/api/emergency/clear', { confirm: true, id: c.state().alerts.emergency?.eventId })).status).toBe(200);

      // It waited through all of that. Its button, and the next start restores.
      await c.close();
      c = await startCore(cfg(root), { ...opts, requestRestart: () => undefined });
      call = at(c);
      expect((await call('/api/core/restart', { restore: true }, { cookie: admin })).status).toBe(200);
      await c.close(undefined, { operator: true });
      c = await startCore(cfg(root), opts);
      expect(c.log.events.some((e) => e.type === 'desk.backup.restored')).toBe(true);
      expect((await at(c)('/api/backup')).json.staged).toBeNull();
      await c.close();
      c = await startCore(cfg(root), { ...opts, requestRestart: () => undefined });
      const none = await at(c)('/api/core/restart', { restore: true }, { cookie: admin });
      expect([none.status, none.json.says]).toEqual([409, 'No restore is waiting.']);
    } finally {
      await c.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
