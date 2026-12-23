// The admin session ends partway (midnight, a sign-out from another device, a core restart): the page asks for the
// code in place and the action goes on, for every step of setup and every page that needs the admin.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToString } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { blankEvent, says, type DeskInfo } from '@openarena/domain';
import type { CoreConfig } from '../../core/src/config.js';
import { startCore, type RunningCore, type StartOptions } from '../../core/src/core.js';
import { resolveEventFolder } from '../../core/src/desk/library.js';
import { DeskContext, post, type DeskContextValue } from '../src/desk.js';
import { fetchEvents, switchEvent } from '../src/events/eventsApi.js';
import { clearKept, readKept, setupKey } from '../src/lib/kept.js';
import { answerSignInAsk, hostSignInAsk, signInAskStore } from '../src/lib/signInAsk.js';
import { post as actionPost } from '../src/pages/allinone/client.js';
import { SignInDialog } from '../src/shell/AdminGate.js';
import { Wizard } from '../src/wizard/Wizard.js';

const ADMIN = 'Kestrel-Harbor-42';
const START = new Date('2027-01-16T23:30:00-08:00').getTime();
const realFetch = globalThis.fetch;

let dir: string;
let core: RunningCore;
let clock = START;
let cookie = '';
/** Every address the page posted to, in order. */
let sent: string[] = [];
/** The code the person types in the dialog, or null for Cancel. */
let types: string | null = ADMIN;
let asked: string[] = [];

/** What the browser does: same address, and the session cookie kept. */
const browserFetch = async (path: string, init: RequestInit = {}): Promise<Response> => {
  sent.push(path);
  const res = await realFetch(`http://127.0.0.1:${core.port}${path}`, { ...init, headers: { ...(init.headers as Record<string, string>), ...(cookie ? { Cookie: cookie } : {}) } });
  const set = /fs_session=([^;]*)/.exec(res.headers.get('set-cookie') ?? '');
  if (set) cookie = set[1] ? `fs_session=${set[1]}` : '';
  return res;
};

/** Starts the core the way core/src/main.ts does: the library picks the folder. */
const start = async (over: Partial<StartOptions> = {}) => {
  const cfg: CoreConfig = { eventsDir: join(dir, 'events'), dataDir: join(dir, 'unused'), settingsDir: join(dir, 'machine'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'unconfigured', program: 'ftc', version: 'test', lan: false, pinned: false };
  const opened = resolveEventFolder(cfg);
  cfg.dataDir = opened.dataDir;
  cfg.eventKey = opened.eventKey;
  core = await startCore(cfg, { library: opened.library, home: opened.home, currentId: opened.currentId, now: () => new Date(clock), ...over });
};
const signIn = () => post('/api/session', { role: 'admin', code: ADMIN });
const desk = async (): Promise<DeskInfo> => (await (await browserFetch('/api/desk')).json()) as DeskInfo;

let unhost: () => void;
let unwatch: () => void;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'openarena-ask-'));
  mkdirSync(join(dir, 'events', 'default'), { recursive: true });
  await start();
  vi.stubGlobal('fetch', browserFetch);
  // Stands in for the person at the dialog.
  unhost = hostSignInAsk();
  unwatch = signInAskStore.subscribe(() => {
    const role = signInAskStore.get();
    if (!role) return;
    asked.push(role);
    void (types === null ? Promise.resolve(false) : post('/api/session', { role, code: types }).then((r) => r.ok)).then((ok) => answerSignInAsk(role, ok));
  });
  expect(await post('/api/wizard/admin-code', { code: ADMIN, confirm: ADMIN })).toMatchObject({ ok: true });
});
afterAll(async () => {
  unwatch();
  unhost();
  vi.unstubAllGlobals();
  await core.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  sent = [];
  asked = [];
  types = ADMIN;
});

/** The three ways a session is gone, or not, partway through setup. */
const ENDS: Array<[string, () => Promise<void>, string[]]> = [
  [
    'the session expired at midnight',
    async () => {
      clock += 24 * 3600_000;
    },
    ['admin'],
  ],
  [
    'another device signed this one out',
    async () => {
      const here = cookie;
      cookie = '';
      await signIn();
      await browserFetch('/api/codes/sign-out', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'admin' }) });
      cookie = here;
      expect((await desk()).session).toBeNull();
    },
    ['admin'],
  ],
  [
    'the core restarted at once',
    async () => {
      await core.close();
      await start();
    },
    [],
  ],
  [
    'the core restarted after midnight',
    async () => {
      await core.close();
      clock += 24 * 3600_000;
      await start();
    },
    ['admin'],
  ],
];

const settings = (s: Record<string, unknown>) => () => post('/api/event/settings', { settings: s });
const SETUP: Array<[string, () => Promise<{ ok: boolean }>]> = [
  ['step 2, whose event', settings({ hostKind: 'groundworkInHouse', hostName: 'Shop', official: false })],
  ['step 3, program and mode', settings({ programId: 'ftc', seasonPackId: 'demo-fictional-ftc', fieldSystemMode: 'allInOne', fieldSystemSource: null })],
  ['step 4, the event', settings({ name: 'Shop Scrimmage', eventKey: 'shop-scrimmage', shortName: 'Scrimmage', startDate: '2027-01-16', endDate: '2027-01-17', timeZone: 'America/Los_Angeles' })],
  ['step 5, the network', () => post('/api/settings/network', { bindings: [], port: 8911, acknowledgeField: false })],
  ['step 6, teams', () => post('/api/teams/import', { csv: 'number,displayName\n101,Gears\n102,Bolts', replace: true })],
];

describe('setup goes on after the admin session ends', () => {
  for (const [how, end, asks] of ENDS) {
    it.each(SETUP)(`${how}: %s`, async (_step, save) => {
      await signIn();
      await end();
      asked = [];
      sent = [];
      expect(await save()).toMatchObject({ ok: true });
      expect(asked).toEqual(asks);
      // The same save goes again after the sign-in; the person types only the code.
      expect(sent.filter((p) => p !== '/api/session')).toHaveLength(asks.length + 1);
    });
  }

  it('Cancel gives the refusal back, and the next save asks again', async () => {
    clock += 24 * 3600_000;
    types = null;
    expect(await SETUP[0]![1]()).toMatchObject({ ok: false, says: 'Sign in with the admin code first.' });
    types = ADMIN;
    expect(await SETUP[0]![1]()).toMatchObject({ ok: true });
    expect(asked).toEqual(['admin', 'admin']);
  });

  it('never sends the action again when the code is wrong', async () => {
    clock += 24 * 3600_000;
    types = 'not the code';
    expect(await SETUP[0]![1]()).toMatchObject({ ok: false, status: 401 });
    expect(sent.filter((p) => p === '/api/event/settings')).toHaveLength(1);
  });

  it('step 7: Finish asks too, and setup is done', async () => {
    clock += 24 * 3600_000;
    expect(await post('/api/wizard/finish', {})).toMatchObject({ ok: true });
    expect(asked).toEqual(['admin']);
  });
});

describe('the other pages ask the same way', () => {
  const PAGES: Array<[string, () => Promise<{ ok: boolean; status?: number; signIn?: unknown }>]> = [
    ['Schedule: make a draft', () => actionPost('/api/schedule/generate', {})],
    ['Schedule: publish', () => actionPost('/api/schedule/publish', {})],
    ['Schedule: change', () => actionPost('/api/schedule/edit', {})],
    ['Backups: the folder', () => actionPost('/api/backup/location', {})],
    ['Backups: check', () => actionPost('/api/backup/restore/check', {})],
    ['Backups: restore', () => actionPost('/api/backup/restore', {})],
    ['Backups: cancel a restore', () => actionPost('/api/backup/restore/cancel', {})],
    ['Mode switch', () => post('/api/event/mode', { mode: 'linked', reason: 'Test' })],
    ['Roles: change the code', () => post('/api/codes/change', { code: 'x', confirm: 'x' })],
    ['Roles: sign out', () => post('/api/codes/sign-out', { ref: 'nobody' })],
    ['Settings: robot control on this computer', () => post('/api/settings/experimental', { ftcRobotControlUnverified: false })],
    ['Events: open', () => post('/api/events/open', { id: 'nope' })],
    ['Events: delete', () => post('/api/events/delete', { id: 'nope' })],
  ];
  it.each(PAGES)('%s', async (_name, act) => {
    clock += 24 * 3600_000;
    const r = await act();
    expect(asked).toEqual(['admin']);
    // The core's own answer to the action, never the sign-in refusal.
    expect(r.signIn).toBeUndefined();
    expect(r.status).not.toBe(401);
  });

  it('Back to events: asks, then closes the event', async () => {
    clock += 24 * 3600_000;
    expect(await switchEvent('close')).toMatchObject({ ok: true });
    expect(asked).toEqual(['admin']);
  });

  it.each([
    ['the Events list', () => fetchEvents().then((l) => l.events.length > 0)],
    ['Playoffs', () => actionPost('/api/playoffs/selection/undo').then((r) => r.status !== 401)],
  ])('a browser that is not the desk signs in as Desk: %s', async (_name, act) => {
    await core.close();
    cookie = '';
    await start({ loopbackIsDesk: false });
    expect(await act()).toBe(true);
    expect(asked).toEqual(['desk']);
  });
});

describe('the wizard after the page loads again', () => {
  const store = new Map<string, string>();
  const wizardDesk = (over: Partial<DeskInfo> = {}) =>
    ({
      dataDir: 'C:/events/shop',
      event: { ...blankEvent(), name: 'Saved name' },
      teams: [],
      programs: [],
      packs: [],
      app: { port: 8911, bindings: [], experimental: { ftcRobotControlUnverified: false } },
      adminCode: { set: true, isDefault: false },
      session: null,
      lan: { interfaces: [] },
      wizard: { needed: true, missing: [] },
      ...over,
    }) as unknown as DeskInfo;
  const render = (d: DeskInfo) => {
    const ctx: DeskContextValue = { desk: d, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };
    return renderToString(
      <DeskContext.Provider value={ctx}>
        <Wizard />
      </DeskContext.Provider>,
    );
  };
  const keep = (part: string, v: unknown) => store.set(`openarena.kept.${setupKey(wizardDesk(), part)}`, JSON.stringify(v));

  beforeEach(() => {
    store.clear();
    vi.stubGlobal('sessionStorage', new Proxy({ getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }, { ownKeys: () => [...store.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) }));
  });

  it('goes back to the same step with what was typed, signed in or not', () => {
    keep('step', 'event');
    keep('draft', { ...blankEvent(), name: 'Typed, not saved' });
    const html = render(wizardDesk());
    expect(html).toContain('Typed, not saved');
    expect(html).toContain('aria-current="step"');
    expect(html).not.toContain('Saved name');
  });

  it('keeps the networks and the team list that were typed', () => {
    keep('step', 'teams');
    keep('teams', 'number\n101');
    expect(render(wizardDesk())).toContain('number\n101');
    keep('step', 'network');
    keep('port', 8955);
    expect(render(wizardDesk())).toContain('value="8955"');
  });

  it('starts at the admin code when none is set, and never shows another event\'s draft', () => {
    keep('step', 'event');
    keep('draft', { ...blankEvent(), name: 'Typed, not saved' });
    expect(render(wizardDesk({ adminCode: { set: false, isDefault: false } as DeskInfo['adminCode'] }))).toContain('Set the admin code');
    expect(render(wizardDesk({ dataDir: 'C:/events/other' }))).not.toContain('Typed, not saved');
  });

  it('forgets the draft once setup is done, and keeps nothing outside setup', () => {
    keep('step', 'event');
    clearKept();
    expect(readKept(setupKey(wizardDesk(), 'step'))).toBeNull();
    expect(setupKey(wizardDesk({ wizard: { needed: false, missing: [] } }), 'teams')).toBeNull();
  });
});

describe('the dialog', () => {
  it('has a place to type the code, and Stop All', () => {
    const ctx = { desk: { adminCode: { set: true } } as unknown as DeskInfo, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false } as DeskContextValue;
    const draw = (role: 'admin' | 'desk') =>
      renderToString(
        <DeskContext.Provider value={ctx}>
          <SignInDialog role={role} />
        </DeskContext.Provider>,
      );
    const html = draw('admin');
    expect(html).toMatch(/<input[^>]*type="password"[^>]*aria-label="Admin code"/);
    expect(html).toContain('Stop All');
    expect(html).toContain(says('access.signInToGoOn'));
    expect(draw('desk')).toContain('Desk sign-in');
  });
});
