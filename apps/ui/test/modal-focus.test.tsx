// Dialogs in a small stand-in DOM, with effects and focus: the operator UI draws again every second, and a sign-in can
// open over another dialog. The keyboard stays where the person is typing.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { act, type ReactNode } from 'react';
import type { Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PIT_REASONS, blankEvent, emptyPits, emptyTeam, initialState, pitsFreedBy, pitsView, placeInPit, planPitLayout, type DeskInfo, type PitPlan } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { SETTLE_MS } from '../src/shell/Settle.js';

/** Just enough of a DOM node for react-dom and Modal. */
class El {
  nodeType = 1;
  parentNode: El | null = null;
  childNodes: El[] = [];
  style: Record<string, unknown> = {};
  attrs = new Map<string, string>();
  options: El[] = [];
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  nodeValue = '';
  value = '';
  constructor(public nodeName: string) {}
  get tagName() { return this.nodeName; }
  get type() { return this.attrs.get('type'); }
  set type(t: string | undefined) { if (t) this.attrs.set('type', t); }
  get ownerDocument() { return doc; }
  get parentElement() { return this.parentNode; }
  get firstChild(): El | null { return this.childNodes[0] ?? null; }
  get lastChild(): El | null { return this.childNodes.at(-1) ?? null; }
  get nextSibling(): El | null { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null; }
  get textContent(): string { return this.nodeType === 3 ? this.nodeValue : this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(t: string) {
    this.childNodes = [];
    if (t) this.appendChild(text(t));
  }
  appendChild(c: El) { return this.insertBefore(c, null); }
  insertBefore(c: El, before: El | null) {
    c.parentNode?.removeChild(c);
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, c);
    c.parentNode = this;
    return c;
  }
  removeChild(c: El) {
    this.childNodes.splice(this.childNodes.indexOf(c), 1);
    c.parentNode = null;
    return c;
  }
  setAttribute(k: string, v: string) { this.attrs.set(k, String(v)); }
  removeAttribute(k: string) { this.attrs.delete(k); }
  addEventListener() {}
  removeEventListener() {}
  contains(n: El | null): boolean {
    for (let e = n; e; e = e.parentNode) if (e === this) return true;
    return false;
  }
  all(): El[] { return this.childNodes.flatMap((c) => [c, ...c.all()]); }
  /** Only the selectors Modal uses. */
  querySelector(modalSelector?: string): El | null {
    if (modalSelector?.endsWith(':checked')) return this.all().find((e) => (e as unknown as { checked?: boolean }).checked === true) ?? null;
    const cls = (e: El) => (e.attrs.get('class') ?? '').split(' ');
    return this.all().find((e) => ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.nodeName) || (e.nodeName === 'BUTTON' && !cls(e).includes('modal-x') && !cls(e).includes('stop') && !e.attrs.has('data-ack'))) ?? null;
  }
  focus() {
    if (!doc.documentElement.contains(this) || this.attrs.has('disabled')) return;
    for (let e: El | null = this; e; e = e.parentNode) if (e.attrs.has('inert')) return;
    focused = this;
  }
}
const text = (t: string) => Object.assign(new El('#text'), { nodeType: 3, nodeValue: t });
const html = new El('HTML');
const body = html.appendChild(new El('BODY'));
let focused: El = body;
const doc = {
  nodeType: 9,
  nodeName: '#document',
  documentElement: html,
  body,
  /** Only the dialogs, for the ones Emergency covers. */
  querySelectorAll: () => body.all().filter((e) => (e.attrs.get('class') ?? '').startsWith('modal-backdrop')),
  addEventListener() {},
  removeEventListener() {},
  createElement: (n: string) => new El(n.toUpperCase()),
  createElementNS: (_ns: string, n: string) => new El(n),
  createTextNode: text,
  get activeElement() { return html.contains(focused) && !focused.attrs.has('disabled') ? focused : body; },
};
const keys = new Set<(e: { key: string }) => void>();
const win = {
  document: doc,
  HTMLIFrameElement: class {},
  addEventListener: (t: string, f: (e: { key: string }) => void) => void (t === 'keydown' && keys.add(f)),
  removeEventListener: (t: string, f: (e: { key: string }) => void) => void (t === 'keydown' && keys.delete(f)),
};

let root: Root;
let createRoot: typeof import('react-dom/client').createRoot;
let ui: { MatchesPage: typeof import('../src/pages/Matches.js').MatchesPage; EventPage: typeof import('../src/pages/Event.js').EventPage; Wizard: typeof import('../src/wizard/Wizard.js').Wizard; TeamsPage: typeof import('../src/pages/Teams.js').TeamsPage; PitsPage: typeof import('../src/pages/Pits.js').PitsPage; SchedulePage: typeof import('../src/pages/Schedule.js').SchedulePage; ScheduleChanges: typeof import('../src/pages/ScheduleChanges.js').ScheduleChanges; SelectionStage: typeof import('../src/pages/playoffs/SelectionStage.js').SelectionStage; EmergencyDialog: typeof import('../src/shell/alerts.js').EmergencyDialog; SignInAsk: typeof import('../src/shell/AdminGate.js').SignInAsk; Modal: typeof import('../src/shell/Modal.js').Modal };
let signedIn = false;
const sent: Array<[string, Record<string, unknown>]> = [];
const kept = new Map<string, string>();
/** Answers in place of the sign-in core, for a test that needs its own routes. */
let core: ((path: string, body: Record<string, unknown> | null) => Response | Promise<Response>) | null = null;

beforeAll(async () => {
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  vi.stubGlobal('fetch', async (path: string, init: { body: string }) => {
    if (core) return core(path, init.body ? (JSON.parse(init.body) as Record<string, unknown>) : null);
    const b = JSON.parse(init.body) as Record<string, unknown>;
    sent.push([path, b]);
    if (path === '/api/session') signedIn = true;
    return signedIn ? Response.json({ ok: true, says: 'Done.' }) : Response.json({ ok: false, says: 'Sign in with the admin code first.', signIn: 'admin' }, { status: 401 });
  });
  // react-dom looks for the DOM when it loads.
  ({ createRoot } = await import('react-dom/client'));
  ui = { ...(await import('../src/pages/Matches.js')), ...(await import('../src/pages/Event.js')), ...(await import('../src/pages/Teams.js')), ...(await import('../src/pages/Pits.js')), ...(await import('../src/pages/Schedule.js')), ...(await import('../src/pages/ScheduleChanges.js')), ...(await import('../src/pages/playoffs/SelectionStage.js')), ...(await import('../src/wizard/Wizard.js')), ...(await import('../src/shell/AdminGate.js')), ...(await import('../src/shell/alerts.js')), ...(await import('../src/shell/Modal.js')) };
  // Loading the pages is slow while the computer is busy.
}, 60_000);
afterAll(() => vi.unstubAllGlobals());

const desk = (over: Partial<DeskInfo> = {}) =>
  ({
    dataDir: 'C:/events/shop',
    event: { ...blankEvent(), name: 'Shop', eventKey: 'shop', programId: 'ftc', fieldSystemMode: 'linked', fieldSystemSource: 'ftc-live', hostKind: 'groundworkInHouse' },
    teams: [],
    programs: [{ programId: 'ftc', displayName: 'FTC', fieldSystems: [{ source: 'ftc-live', label: 'FTC Live' }] }],
    packs: [],
    app: { port: 8911, bindings: [], experimental: { ftcRobotControlUnverified: false } },
    adminCode: { set: true, isDefault: false },
    session: { role: 'admin' },
    lan: { interfaces: [] },
    wizard: { needed: false, missing: [] },
    ...over,
  }) as unknown as DeskInfo;

/** What the shell does every second: a new desk and a new context. */
const draw = (d: DeskInfo, page: () => ReactNode) =>
  act(async () => {
    const ctx: DeskContextValue = { desk: { ...d }, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };
    root.render(
      <DeskContext.Provider value={ctx}>
        {page()}
        <ui.SignInAsk />
      </DeskContext.Provider>,
    );
  });
const props = (e: El) => (e as unknown as Record<string, Record<string, (e: unknown) => void>>)[Object.keys(e).find((k) => k.startsWith('__reactProps$'))!]!;
const find = (what: string, by: (e: El) => boolean) => {
  const e = body.all().filter(by).at(-1);
  if (!e) throw new Error(`No ${what} on the page`);
  return e;
};
const button = (label: string) => find(label, (e) => e.nodeName === 'BUTTON' && e.textContent === label);
/** One part of the Event page, from its first page. */
const tile = (title: string) => find(title, (e) => e.nodeName === 'BUTTON' && e.textContent.startsWith(title));
const field = (id: string) => find(id, (e) => e.attrs.get('id') === id);
const codeField = () => find('Admin code', (e) => e.attrs.get('aria-label') === 'Admin code');
const click = (e: El) => {
  e.focus();
  // A press a while after the page came up, so nothing takes it for the second half of a double tap.
  return act(async () => props(e).onClick!({ timeStamp: performance.now() + 1000 }));
};
const type = (e: El, value: string) => {
  e.focus();
  return act(async () => props(e).onChange!({ target: { value } }));
};
/** Where the keyboard is, as a word: a whole element is too big to print. */
const at = () => doc.activeElement.attrs.get('aria-label') ?? doc.activeElement.attrs.get('id') ?? doc.activeElement.nodeName;
const dialogs = () => body.all().filter((e) => e.attrs.get('role') === 'dialog').map((e) => e.attrs.get('aria-label'));
const press = (key: string) => act(async () => [...keys].forEach((f) => f({ key })));

beforeEach(() => {
  core = null;
  signedIn = false;
  sent.length = 0;
  kept.clear();
  root = createRoot(body.appendChild(new El('DIV')) as unknown as Element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  body.childNodes = [];
  focused = body;
});

describe('the Matches page with two fields', () => {
  it('never changes the field by itself while a match is on the one that is shown', async () => {
    core = () => Response.json({ ok: false });
    const s = initialState();
    s.mode = { fieldMode: 'allInOne', fieldSystem: null, official: false, changedAt: null };
    s.event = { settings: { eventKey: 'shop', name: 'Shop', programId: 'ftc', seasonPackId: 'x', timeZone: 'America/Los_Angeles', hostKind: 'teamHostedPractice', fields: [{ fieldId: '1', label: 'Field 1' }, { fieldId: '2', label: 'Field 2' }], scorerStations: [], tables: [] } } as never;
    const record = (n: number, fieldId: string, state: string) => ({ match: { matchKey: `qm${n}`, level: 'qualification', number: n, fieldId, scheduledStart: '2027-02-06T10:42:00.000-08:00', sides: [] }, state, isReplay: false, period: null, startedAt: null });
    s.matches = { byKey: { qm1: record(1, '1', 'scheduled'), qm2: record(2, '2', 'loaded') }, order: ['qm1', 'qm2'], onField: { '1': null, '2': 'qm2' } } as never;
    const shown = () => body.all().filter((e) => e.nodeName === 'BUTTON' && e.attrs.get('aria-pressed') === 'true' && e.textContent.startsWith('Field ')).map((e) => e.textContent.slice(0, 7));
    const now = async (change: () => void) => {
      change();
      await draw(desk(), () => <ui.MatchesPage state={{ ...s }} />);
      return shown();
    };
    expect(await now(() => {})).toEqual(['Field 2']);
    // Somebody loads a match on the first field.
    expect(await now(() => void (s.matches = { ...s.matches, byKey: { ...s.matches.byKey, qm1: record(1, '1', 'loaded') as never }, onField: { '1': 'qm1', '2': 'qm2' } }))).toEqual(['Field 2']);
    await click(find('Field 1', (e) => e.nodeName === 'BUTTON' && e.textContent.startsWith('Field 1')));
    expect(await now(() => {})).toEqual(['Field 1']);
  });
});

describe('the sign-in over another dialog', () => {
  const state = initialState();
  const OVER: Array<[string, DeskInfo, () => ReactNode, () => Promise<void>, string, string]> = [
    [
      'Switch mode',
      desk(),
      () => <ui.EventPage state={state} />,
      async () => {
        await click(tile('FIELD SYSTEM'));
        await click(button('Switch mode'));
        await type(field('sw-reason'), 'League asked');
        await type(field('sw-code'), 'Kestrel-Harbor-42');
        await click(button('Yes, switch'));
      },
      'Switch to all-in-one mode',
      '/api/event/mode',
    ],
    [
      'Change the code, in setup',
      desk({ wizard: { needed: true, missing: [] }, event: null }),
      () => <ui.Wizard />,
      async () => {
        await click(button('Change the code'));
        await type(field('rc-code'), 'Heron-Cedar-77');
        await type(field('rc-confirm'), 'Heron-Cedar-77');
        await type(field('rc-admin'), 'Kestrel-Harbor-42');
        await click(button('Save code'));
      },
      'Change the admin code',
      '/api/codes/change',
    ],
  ];
  it.each(OVER)('%s: the code field keeps the keyboard while the shell draws again, and the action goes on', async (_name, d, page, fill, title, path) => {
    await draw(d, page);
    await fill();
    expect(dialogs()).toEqual([title, 'Admin sign-in']);
    for (let i = 0; i < 4; i++) {
      await draw(d, page);
      expect(at()).toBe('Admin code');
    }
    await type(codeField(), 'Kestrel-Harbor-42');
    await act(async () => props(find('form', (e) => e.nodeName === 'FORM')).onSubmit!({ preventDefault() {} }));
    expect(sent.map(([p]) => p)).toEqual([path, '/api/session', path]);
    expect(sent[2]).toEqual(sent[0]);
    expect(dialogs()).toEqual([]);
  });

  it.each(OVER)('%s: Esc closes only the sign-in, and the keyboard goes back to the dialog under it', async (_name, d, page, fill, title) => {
    await draw(d, page);
    await fill();
    await press('Escape');
    expect(dialogs()).toEqual([title]);
    expect(find(title, (e) => e.attrs.get('role') === 'dialog').contains(doc.activeElement)).toBe(true);
    await press('Escape');
    expect(dialogs()).toEqual([]);
  });
});

describe('two desks on the Event page', () => {
  it('saves only what was typed here, and shows what the other desk saved', async () => {
    signedIn = true;
    const page = () => <ui.EventPage state={initialState()} />;
    const event = desk().event!;
    await draw(desk(), page);
    await click(tile('EVENT DETAILS'));
    await type(field('ev-host'), 'Shop crew');
    await draw(desk({ event: { ...event, name: 'Shop finals' } }), page);
    expect(props(field('ev-name')).value).toBe('Shop finals');
    await click(button('Save'));
    expect(sent).toEqual([['/api/event/settings', { settings: { hostName: 'Shop crew' }, from: { hostName: event.hostName } }]]);
  });
});

describe('two desks on one schedule and one selection', () => {
  it('never moves on to another match or team by itself', async () => {
    signedIn = true;
    const match = (n: number, state = 'scheduled') => ({ match: { matchKey: `qm${n}`, level: 'qualification', number: n, fieldId: '1', scheduledStart: '2027-02-06T17:00:00.000Z', sides: [{ id: 'red', teams: [`9990${n}`] }, { id: 'blue', teams: [`9991${n}`] }] }, state, isReplay: false, period: null, startedAt: null });
    const at = (first: string) => {
      const s = initialState();
      s.mode = { ...s.mode, fieldMode: 'allInOne' };
      const order = ['99901', '99902', '99911', '99912', '99920'];
      s.teams = { order, byNumber: Object.fromEntries(order.map((t) => [t, emptyTeam(t, 'ftc')])) };
      s.matches = { ...s.matches, order: ['qm1', 'qm2'], byKey: { qm1: match(1, first), qm2: match(2) } as never };
      s.schedule.publishedLevels = ['qualification'];
      return s;
    };
    await draw(desk(), () => <ui.ScheduleChanges state={at('scheduled')} />);
    const picks = () => body.all().filter((e) => e.nodeName === 'SELECT').map((e) => props(e).value as unknown);
    expect(picks()).toEqual(['swap', 'qm1', '99901', '99902']);
    await type(find('reason', (e) => e.nodeName === 'INPUT' && e.attrs.has('required')), 'Broken robot');
    // Another desk loads the match.
    await draw(desk(), () => <ui.ScheduleChanges state={at('loaded')} />);
    expect(picks().slice(0, 3)).toEqual(['swap', '', '']);
    expect(body.textContent).toContain('Changed meanwhile. Pick again');
    expect(props(button('Apply the change')).disabled).toBe(true);
  });

  it('asks before UNDO takes back what another desk pressed', async () => {
    const s = initialState();
    const seeds = ['99901', '99902', '99903', '99904'];
    const clock = { mode: 'off', at: '2027-02-06T17:00:00.000Z', leftMs: 0, ofMs: 0 };
    s.playoffs.selection = { ...s.playoffs.selection, status: 'open', seedOrder: seeds, startedEventId: 'start', run: { size: 2, playing: 2, count: 2, down: [true], skippedCaptains: true, absent: [], steps: [{ kind: 'join', team: '99903', alliance: 1, eventId: 'theirs' }], clock, invite: null, rev: 2 } } as never;
    const runs: unknown[] = [];
    const act = { busy: false, reply: null, run: async (...a: unknown[]) => (runs.push(a), { ok: true, status: 200 }) } as never;
    const page = () => <ui.SelectionStage state={s} pack={{ alliances: {}, playoffFormats: [] } as never} act={act} />;
    await draw(desk(), page);
    const settled = () => new Promise((r) => setTimeout(r, SETTLE_MS + 50));
    await settled();
    await click(tile('UNDO'));
    expect(dialogs()).toEqual(['Take back what another desk did?']);
    expect(runs).toEqual([]);
    await click(button('TAKE IT BACK'));
    expect(runs).toEqual([['/api/playoffs/selection/undo', { rev: 2 }]]);
    // That desk presses one more while the question is open: the answer still names the step that was asked about.
    await click(tile('UNDO'));
    const { selection } = s.playoffs;
    s.playoffs.selection = { ...selection, run: { ...selection.run!, steps: [...selection.run!.steps, { kind: 'join', team: '99904', alliance: 2, eventId: 'theirs too' }], rev: 3 } } as never;
    await draw(desk(), page);
    await settled();
    await click(button('TAKE IT BACK'));
    expect(runs[1]).toEqual(['/api/playoffs/selection/undo', { rev: 2 }]);
  });
});

describe('one dialog', () => {
  it('keeps the keyboard in the field the person is in, and Esc uses the newest onClose', async () => {
    const closed: number[] = [];
    let n = 0;
    const page = () => {
      const now = ++n;
      return (
        <ui.Modal title="One" onClose={() => closed.push(now)} actions={null}>
          <input id="a" />
          <input id="b" />
        </ui.Modal>
      );
    };
    await draw(desk(), page);
    expect(at()).toBe('a');
    field('b').focus();
    await draw(desk(), page);
    await draw(desk(), page);
    expect(at()).toBe('b');
    await press('Escape');
    expect(closed).toEqual([3]);
  });

  it('starts on the choice that is picked, not on the first one', async () => {
    const kinds = ['Evacuate', 'Shelter', 'Hold'];
    await draw(desk(), () => (
      <ui.Modal title="Kind" onClose={() => {}} actions={null}>
        {kinds.map((k) => (
          <input key={k} type="radio" name="kind" aria-label={k} checked={k === 'Hold'} onChange={() => {}} />
        ))}
      </ui.Modal>
    ));
    expect(at()).toBe('Hold');
  });

  it('Esc never reaches the dialog under it, even when that one is not busy', async () => {
    const closed: string[] = [];
    await draw(desk(), () => ['under', 'over'].map((t) => <ui.Modal key={t} title={t} onClose={() => closed.push(t)} actions={null}><input id={t} /></ui.Modal>));
    expect(at()).toBe('over');
    await press('Escape');
    expect(closed).toEqual(['over']);
  });
});

describe('Emergency and another dialog', () => {
  const closed: string[] = [];
  const Emergency = () => <ui.EmergencyDialog mode="raise" state={initialState()} onClose={() => closed.push('Emergency')} />;
  const other = () => (
    <ui.Modal title="Other" onClose={() => closed.push('Other')} actions={null}>
      <input id="first" />
      <input id="second" />
    </ui.Modal>
  );
  const backOf = (title: string) => find(title, (e) => e.attrs.get('role') === 'dialog' && e.attrs.get('aria-label') === title).parentNode!;
  const inert = (title: string) => backOf(title).attrs.has('inert');
  const RAISE = 'Raise the emergency banner';
  beforeEach(() => void (closed.length = 0));
  // The desk draws Emergency before the dialogs of its keys and before the hold, so the place in the page says nothing.
  const page = (emergency: boolean, under: boolean) => () => [emergency ? <Emergency key="e" /> : null, under ? <div key="o">{other()}</div> : null];

  it('opens on top, takes the keyboard and keeps it; after it the dialog under it goes on where it was', async () => {
    await draw(desk(), page(false, true));
    field('second').focus();
    act(() => props(backOf('Other')).onFocusCapture!({ target: field('second') }));
    // The press on Emergency takes the keyboard to its button.
    focused = body;
    await draw(desk(), page(true, true));
    expect(backOf(RAISE).attrs.get('class')).toBe('modal-backdrop first');
    expect([inert(RAISE), inert('Other')]).toEqual([false, true]);
    expect(backOf(RAISE).contains(doc.activeElement)).toBe(true);
    field('first').focus();
    await draw(desk(), page(true, true));
    expect(backOf(RAISE).contains(doc.activeElement)).toBe(true);
    await draw(desk(), page(false, true));
    expect(inert('Other')).toBe(false);
    expect(at()).toBe('second');
  });

  it('stays on top of a dialog that opens later', async () => {
    await draw(desk(), page(true, false));
    await draw(desk(), page(true, true));
    expect([inert(RAISE), inert('Other')]).toEqual([false, true]);
    expect(backOf(RAISE).contains(doc.activeElement)).toBe(true);
    await press('Escape');
    expect(closed).toEqual(['Emergency']);
    await draw(desk(), page(false, true));
    expect(at()).toBe('first');
  });

  it('one Esc closes one dialog, also when the page draws again before the next listener, and a held Esc closes no more', async () => {
    let open = true;
    const both = () => page(open, true)();
    await draw(desk(), page(true, false));
    await draw(desk(), both);
    const esc = { key: 'Escape' };
    for (const f of [...keys]) {
      await act(async () => f(esc));
      if (closed.length) open = false;
      await draw(desk(), both);
    }
    await act(async () => [...keys].forEach((f) => f({ key: 'Escape', repeat: true } as never)));
    expect(closed).toEqual(['Emergency']);
    await press('Escape');
    expect(closed).toEqual(['Emergency', 'Other']);
  });
});

describe('every layer of the desk', () => {
  const src = fileURLToPath(new URL('../src', import.meta.url));
  const files = (readdirSync(src, { recursive: true }) as string[]).map((f) => f.replace(/\\/g, '/')).map((f) => [f, /\.(tsx?|css)$/.test(f) ? readFileSync(`${src}/${f}`, 'utf8') : ''] as const);
  const having = (what: RegExp) => files.filter(([, t]) => what.test(t)).map(([f]) => f);

  it('every dialog is a Modal, and only Emergency stands over the others', () => {
    expect(having(/role="(alert)?dialog"|aria-modal="true" /)).toEqual(['shell/Modal.tsx']);
    expect(having(/showModal\(|<dialog/)).toEqual([]);
    expect(having(/<Modal[^>]*\sfirst\s/)).toEqual(['shell/alerts.tsx']);
  });

  it('only the bar with Stop All, the calls, the toasts and the menus stand over Emergency', () => {
    const z = files.filter(([f]) => f.endsWith('.css')).flatMap(([, t]) => [...t.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1]!.trim(), Number(/z-index:\s*(\d+)/.exec(m[2]!)?.[1] ?? 0)] as const));
    expect(z.filter(([, n]) => n >= 100).sort((a, b) => a[1] - b[1])).toEqual([
      ['.modal-backdrop', 100],
      ['.modal-backdrop.first', 101],
      ['.connbar-stop-slot', 102],
      ['.desk-calls', 102],
      ['.toast-lane', 120],
      ['.menu', 150],
    ]);
  });
});

describe('changes that take a pit away', () => {
  const good = (p: PitPlan) => {
    if (!p.ok) throw new Error(p.says);
    return p.pits;
  };
  const numbers = ['99901', '99902'];
  const teams = numbers.map((n) => ({ ...emptyTeam(n, 'ftc'), pitLocation: 'Old 7' }));
  const layout = good(planPitLayout(emptyPits(), [{ areaId: 'gym', name: 'Gym', rows: 2, columns: 2 }]));
  // 99902 is in B1 by a random draw, so it is not locked.
  const placed = good(placeInPit(good(placeInPit(layout, numbers, { team: '99901', pit: 'A1' })), numbers, { team: '99902', pit: 'B1', lock: false }));
  const view = (pits = placed) => ({ pitList: false, reasons: PIT_REASONS, ...pitsView(pits, numbers) });
  const state = initialState();

  it('Teams shows the pit from the layout, and asks before a team with a pit leaves the list', async () => {
    const saved: Array<Record<string, unknown>> = [];
    core = (path, b) => {
      if (path === '/api/teams/save') {
        const { refusal } = pitsFreedBy(placed, (b!.teams as typeof teams).map((t) => t.number), b!.askPits === true);
        if (refusal && b!.allowLosing !== true) return Response.json(refusal, { status: 409 });
        saved.push(b!);
      }
      return Response.json(path === '/api/pits' ? { ok: true, pits: view() } : { ok: true });
    };
    await draw(desk({ teams }), () => <ui.TeamsPage state={state} />);
    expect(body.textContent).toContain('B1');
    expect(body.all().some((e) => e.attrs.get('aria-label') === 'Pit, row 1')).toBe(false);
    await click(find('remove', (e) => e.attrs.get('aria-label') === 'Remove team 99902'));
    await click(button('Save teams'));
    expect(dialogs()).toEqual(['Free these pits?']);
    expect(body.textContent).toContain('This list takes away the pit of 1 team.');
    expect(body.textContent).toContain('Team 99902 would lose pit B1.');
    expect(saved).toEqual([]);
    await click(button('Go back'));
    expect(saved).toEqual([]);
    await click(button('Save teams'));
    await click(button('Remove and free the pits'));
    // The pit typed in an older version goes along, so nothing is lost.
    expect(saved).toEqual([{ teams: [teams[0]], askPits: true, allowLosing: true }]);
    expect(dialogs()).toEqual([]);
  });

  it('Teams never saves over another desk, and adds its changes to what was typed', async () => {
    const saved: Array<Record<string, unknown>> = [];
    let version = 'v1';
    core = (path, b) => {
      if (path !== '/api/teams/save') return Response.json({ ok: true, pits: view(emptyPits()) });
      if (b!.version !== version) return Response.json({ ok: false, says: 'Someone else changed the team list.', code: 'teamsChanged' }, { status: 409 });
      saved.push(b!);
      return Response.json({ ok: true });
    };
    const page = () => <ui.TeamsPage state={state} />;
    const box = (label: string) => find(label, (e) => e.attrs.get('aria-label') === label);
    await draw(desk({ teams, teamsVersion: 'v1' }), page);
    await type(box('Pit, row 2'), 'B7');
    version = 'v2';
    const theirs = [{ ...teams[0]!, displayName: 'Renamed' }, teams[1]!, emptyTeam('99903', 'ftc')];
    await draw(desk({ teams: theirs, teamsVersion: 'v2' }), page);
    await click(button('Save teams'));
    expect(saved).toEqual([]);
    expect(dialogs()).toEqual(['The team list changed']);
    expect(body.textContent).toContain('Team 99901 was changed: team name.');
    expect(body.textContent).toContain('Team 99903 was added.');
    await click(button('Go back'));
    expect(props(box('Pit, row 2')).value).toBe('B7');
    await click(button('Save teams'));
    await click(button('Add their changes'));
    expect(dialogs()).toEqual([]);
    expect(props(box('Team name, row 1')).value).toBe('Renamed');
    await click(button('Save teams'));
    expect(saved).toEqual([{ teams: [theirs[0], { ...teams[1], pitLocation: 'B7' }, theirs[2]], askPits: true, version: 'v2' }]);
  });

  it('Teams keeps what was typed while a save was on its way, and saves it next', async () => {
    const saves: Array<Record<string, unknown>> = [];
    let answer: (r: Response) => void = () => undefined;
    core = (path, b) => {
      if (path !== '/api/teams/save') return Response.json({ ok: true, pits: view(emptyPits()) });
      saves.push(b!);
      return new Promise<Response>((done) => (answer = done));
    };
    const page = () => <ui.TeamsPage state={state} />;
    const box = (label: string) => find(label, (e) => e.attrs.get('aria-label') === label);
    await draw(desk({ teams, teamsVersion: 'v1' }), page);
    await type(box('City, row 1'), 'First');
    await click(button('Save teams'));
    await type(box('City, row 2'), 'Second');
    const saved = [{ ...teams[0]!, city: 'First' }, teams[1]!];
    await act(async () => answer(Response.json({ ok: true, teams: saved, version: 'v2' })));
    await draw(desk({ teams: saved, teamsVersion: 'v2' }), page);
    expect(props(box('City, row 2')).value).toBe('Second');
    await click(button('Save teams'));
    expect(saves[1]).toEqual({ teams: [saved[0], { ...teams[1], city: 'Second' }], askPits: true, version: 'v2' });
    await act(async () => answer(Response.json({ ok: true, teams: saves[1]!.teams, version: 'v3' })));
    expect(body.textContent).not.toContain('Unsaved changes');
  });

  it('Teams exports the pit from the layout, and the typed pit while there is none', async () => {
    const files: Blob[] = [];
    let pits = placed;
    core = () => Response.json({ ok: true, pits: view(pits) });
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => (files.push(b as Blob), 'blob:x'));
    const link = doc.createElement;
    doc.createElement = (n) => Object.assign(link(n), { click() {} });
    try {
      await draw(desk({ teams: [...teams, emptyTeam('99903', 'ftc')] }), () => <ui.TeamsPage state={state} />);
      await click(button('Export teams (CSV)'));
      pits = emptyPits();
      await click(button('Export teams (CSV)'));
      core = () => Response.json({ ok: false, says: 'Sign in first.' }, { status: 401 });
      await click(button('Export teams (CSV)'));
    } finally {
      doc.createElement = link;
      vi.restoreAllMocks();
    }
    const column = async (f: Blob) => (await f.text()).trim().split('\n').map((l) => l.split(',')[6]);
    expect(files).toHaveLength(2);
    expect(await column(files[0]!)).toEqual(['pitLocation', 'A1', 'B1', '']);
    expect(await column(files[1]!)).toEqual(['pitLocation', 'Old 7', 'Old 7', '']);
  });

  it('An import that replaces the list asks about every pit it would take away', async () => {
    const imports: Array<Record<string, unknown>> = [];
    core = (path, b) => {
      if (path !== '/api/teams/import') return Response.json({ ok: true, pits: view() });
      const { refusal } = pitsFreedBy(placed, ['99901'], b!.askPits === true);
      if (refusal && b!.allowLosing !== true) return Response.json(refusal, { status: 409 });
      imports.push(b!);
      return Response.json({ ok: true, imported: 1 });
    };
    await draw(desk({ teams }), () => <ui.TeamsPage state={state} />);
    await type(field('team-csv'), 'number\n99901');
    await act(async () => props(find('Replace', (e) => e.attrs.get('type') === 'checkbox')).onChange!({ target: { checked: true } }));
    await click(button('Import'));
    expect(imports).toEqual([]);
    expect(dialogs()).toEqual(['Free these pits?']);
    expect(body.textContent).toContain('Team 99902 would lose pit B1.');
    await click(button('Remove and free the pits'));
    expect(imports).toEqual([{ csv: 'number\n99901', replace: true, askPits: true, allowLosing: true }]);
  });

  it('Teams keeps the typed pit while there is no layout', async () => {
    core = () => Response.json({ ok: true, pits: view(emptyPits()) });
    await draw(desk({ teams }), () => <ui.TeamsPage state={state} />);
    expect(body.all().some((e) => e.attrs.get('aria-label') === 'Pit, row 1')).toBe(true);
  });

  it('Pits names how many teams a smaller layout drops, and sends it only after a yes', async () => {
    const layouts: Array<Record<string, unknown>> = [];
    let pits = placed;
    core = (path, b) => {
      if (path !== '/api/pits/layout') return Response.json({ ok: true, pits: view(pits) });
      layouts.push(b!);
      const r = planPitLayout(pits, b!.areas, { allowLosing: b!.allowLosing === true });
      if (!r.ok) return Response.json(r, { status: r.status });
      pits = r.pits;
      return Response.json({ ok: true, says: r.says, pits: view(pits) });
    };
    await draw(desk({ teams }), () => <ui.PitsPage state={state} />);
    await type(field('pit-rows-0'), '1');
    await act(async () => props(find('form', (e) => e.nodeName === 'FORM')).onSubmit!({ preventDefault() {} }));
    expect(dialogs()).toEqual(['Change the layout?']);
    expect(body.textContent).toContain('This change takes away the pit of 1 team.');
    expect(body.textContent).toContain('Team 99902 would lose pit B1.');
    expect(pits).toBe(placed);
    await click(button('Change it anyway'));
    expect(layouts.map((l) => l.allowLosing)).toEqual([undefined, true]);
    expect(pits.placements.map((p) => p.team)).toEqual(['99901']);
    expect(dialogs()).toEqual([]);
  });

  it('Pits keeps a layout that is typed but not saved when one pit is marked on the map', async () => {
    let pits = placed;
    core = (path, b) => {
      if (path === '/api/pits/layout') pits = good(planPitLayout(pits, b!.areas));
      return Response.json({ ok: true, says: 'Done.', pits: view(pits) });
    };
    await draw(desk({ teams }), () => <ui.PitsPage state={state} />);
    await type(field('pit-rows-0'), '4');
    await click(find('pit', (e) => e.attrs.get('aria-label') === 'Pit A2, free'));
    await click(button('Mark as not usable'));
    expect(dialogs()).toEqual([]);
    expect(pits.areas[0]).toMatchObject({ rows: 2, cells: [{ row: 1, column: 2, use: 'blocked' }] });
    // Four rows of two, without the pit just marked.
    expect(body.textContent).toContain('7 pits for 2 teams.');
    await act(async () => props(find('form', (e) => e.nodeName === 'FORM')).onSubmit!({ preventDefault() {} }));
    expect(pits.areas[0]).toMatchObject({ rows: 4, cells: [{ row: 1, column: 2, use: 'blocked' }] });
  });

  it('Pits keeps a layout that is typed but not saved while another page is open', async () => {
    core = () => Response.json({ ok: true, says: 'Done.', pits: view() });
    const page = (at: string, eventKey = 'shop') => draw(desk({ teams, event: { ...blankEvent(), eventKey } }), () => (at === 'pits' ? <ui.PitsPage state={state} /> : <p>Teams</p>));
    await page('pits');
    await type(field('pit-rows-0'), '9');
    await page('teams');
    await page('pits');
    expect(field('pit-rows-0').value).toBe('9');
    // Another event starts from its own layout.
    await page('teams');
    await page('pits', 'other');
    expect(field('pit-rows-0').value).toBe('2');
    await page('teams');
    await page('pits');
    await click(button('Undo changes'));
    await page('teams');
    await page('pits');
    expect(field('pit-rows-0').value).toBe('2');
  });

  it('Pits keeps a pit closed that another window closed after the layout was typed', async () => {
    let pits = placed;
    core = (path, b) => {
      if (path === '/api/pits/layout') pits = good(planPitLayout(pits, b!.areas));
      return Response.json({ ok: true, says: 'Done.', pits: view(pits) });
    };
    const page = (at: string) => draw(desk({ teams, event: { ...blankEvent(), eventKey: 'shop' } }), () => (at === 'pits' ? <ui.PitsPage state={state} /> : <p>Teams</p>));
    await page('pits');
    await type(field('pit-rows-0'), '4');
    await page('teams');
    const inspection = { row: 2, column: 2, use: 'reserved', label: 'Inspection' };
    pits = good(planPitLayout(pits, [{ areaId: 'gym', name: 'Gym', rows: 2, columns: 2, cells: [inspection] }]));
    await page('pits');
    expect(body.textContent).toContain('7 pits for 2 teams.');
    await act(async () => props(find('form', (e) => e.nodeName === 'FORM')).onSubmit!({ preventDefault() {} }));
    expect(pits.areas[0]).toMatchObject({ rows: 4, cells: [inspection] });
  });

  it('Pits swaps two teams and places at random without a drag, and asks before it moves placed teams', async () => {
    const asked: Array<[string, unknown]> = [];
    core = (path, b) => {
      if (b) asked.push([path, b]);
      return Response.json({ ok: true, says: 'Done.', pits: view() });
    };
    await draw(desk({ teams }), () => <ui.PitsPage state={state} />);
    await click(find('pit', (e) => e.attrs.get('aria-label') === 'Pit A1, team 99901, locked'));
    expect(dialogs()).toEqual(['Pit A1: team 99901']);
    await type(field('pit-to'), 'B1');
    await click(button('Swap the two teams'));
    await click(button('Place every team at random'));
    expect(dialogs()).toEqual(['Place every team again?']);
    expect(body.textContent).toContain('1 team with a pit may move to another one. 1 locked team stays in place.');
    await click(button('Place every team at random'));
    expect(asked).toEqual([
      ['/api/pits/swap', { teams: ['99901', '99902'] }],
      ['/api/pits/shuffle', {}],
    ]);
  });
});

describe('the schedule form', () => {
  it("shows the season's minutes also when no schedule fits at first", async () => {
    const state = initialState();
    state.mode = { fieldMode: 'allInOne', fieldSystem: null, official: false, changedAt: null };
    state.teams = { byNumber: { '99901': emptyTeam('99901', 'ftc') }, order: ['99901'] };
    state.event = { settings: { ...blankEvent(), startDate: '2027-03-13', endDate: '2027-03-13', timeZone: 'America/New_York' } };
    core = () => Response.json({ ok: false, says: 'No schedule fits this request.', problems: ['The days are too short.'], result: { used: { cycleTimeSec: 450, matchSec: 158, turnaroundMin: 8 } } }, { status: 422 });
    await draw(desk(), () => <ui.SchedulePage state={state} />);
    await act(async () => void (await new Promise((done) => setTimeout(done, 500))));
    const shown = body.all().filter((e) => e.nodeName === 'INPUT').map((e) => props(e)).filter((p) => (p.inputMode as unknown) === 'decimal').map((p) => p.value).slice(0, 2);
    expect(body.textContent).toContain('The days are too short.');
    expect(shown).toEqual(['7.5', '8']);
  });
});

describe('setup keeps what was picked', () => {
  const keep = (part: string, v: unknown) => kept.set(`openarena.kept.C:/events/shop|${part}`, JSON.stringify(v));
  const setup = (over: Partial<DeskInfo> = {}) => desk({ wizard: { needed: true, missing: [] }, lan: { interfaces: [{ address: '192.168.1.172', name: 'Wi-Fi', looksLikeField: false }] } as unknown as DeskInfo['lan'], ...over });

  it('a picked network that is gone has a row, and unchecking it lets the save go', async () => {
    signedIn = true;
    keep('step', 'network');
    keep('networks', [['10.99.99.5', 'production'], ['192.168.1.172', 'production']]);
    await draw(setup(), () => <ui.Wizard />);
    await act(async () => props(field('net-10.99.99.5')).onChange!({ target: { checked: false } }));
    await click(button('Save and continue'));
    expect(sent).toEqual([['/api/settings/network', { bindings: [{ address: '192.168.1.172', category: 'production' }], port: 8911, acknowledgeField: false }]]);
  });

  it('the team list comes back with Replace the whole list, and an import clears both', async () => {
    signedIn = true;
    keep('step', 'teams');
    await draw(setup(), () => <ui.Wizard />);
    const replace = () => find('Replace', (e) => e.attrs.get('type') === 'checkbox');
    await type(field('team-csv'), 'number\n101');
    await act(async () => props(replace()).onChange!({ target: { checked: true } }));
    // The page loads again.
    await act(async () => root.unmount());
    root = createRoot(body.appendChild(new El('DIV')) as unknown as Element);
    await draw(setup(), () => <ui.Wizard />);
    expect(props(replace()).checked).toBe(true);
    await click(button('Import'));
    expect(sent).toEqual([['/api/teams/import', { csv: 'number\n101', replace: true, askPits: true }]]);
    expect(props(replace()).checked).toBe(false);
  });

  /** What the last step reads. */
  const READY = { lan: { interfaces: [], endpoints: [] } } as unknown as Partial<DeskInfo>;

  it('Save and continue imports the list in the box first, and stays on the step when it is refused', async () => {
    const step = () => JSON.parse(kept.get('openarena.kept.C:/events/shop|step')!) as string;
    keep('step', 'teams');
    core = () => Response.json({ ok: false, says: 'Line 2 has no number.' }, { status: 422 });
    await draw(setup(READY), () => <ui.Wizard />);
    await type(field('team-csv'), 'number\nBolts');
    await click(button('Save and continue'));
    expect(step()).toBe('teams');
    expect(body.textContent).toContain('Line 2 has no number.');
    core = null;
    signedIn = true;
    await type(field('team-csv'), 'number\n101');
    await click(button('Save and continue'));
    expect(sent).toEqual([['/api/teams/import', { csv: 'number\n101', replace: false, askPits: true }]]);
    expect(step()).toBe('ready');
  });

  it('the program step does not go on without a season pack', async () => {
    signedIn = true;
    keep('step', 'program');
    const program = { programId: 'demo', displayName: 'Demo', fieldSystems: [] };
    const packs = [{ packId: 'one', programId: 'demo', gameName: 'One', seasonLabel: '2026', fictional: false }];
    const draft = { ...blankEvent(), programId: 'demo', fieldSystemMode: 'allInOne' };
    keep('draft', draft);
    await draw(setup({ programs: [program], packs } as unknown as Partial<DeskInfo>), () => <ui.Wizard />);
    await click(button('Save and continue'));
    expect(body.textContent).toContain('Choose the season pack.');
    expect(sent).toEqual([]);
    expect(kept.get('openarena.kept.C:/events/shop|step')).toBe('"program"');
  });

  it('Save and continue goes on at once with an empty box', async () => {
    signedIn = true;
    keep('step', 'teams');
    await draw(setup(READY), () => <ui.Wizard />);
    await click(button('Save and continue'));
    expect(sent).toEqual([]);
    expect(kept.get('openarena.kept.C:/events/shop|step')).toBe('"ready"');
  });
});

describe('a part that fails', () => {
  it('answers the question before a correction both ways, also where scrollIntoView returns a promise', async () => {
    const { ConfirmCorrection } = await import('../src/pages/Results.js');
    const scroll = vi.fn(() => Promise.resolve());
    (El.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = scroll;
    for (const label of ['Keep the old result', 'Yes, correct it anyway']) {
      let open = true;
      const close = () => void (open = false);
      const page = () => (
        <div>
          Results
          {open ? <ConfirmCorrection question="Alliance 2 instead of Alliance 1." busy={false} onYes={close} onNo={close} /> : null}
        </div>
      );
      await draw(desk(), page);
      await click(button(label));
      await draw(desk(), page);
      expect(body.textContent).toContain('Results');
      expect(body.textContent).not.toContain('Alliance 2');
    }
    expect(scroll).toHaveBeenCalledTimes(2);
  });

  it('leaves the event bar in place, and opens again', async () => {
    const { Fault, PageFault, WindowFault } = await import('../src/shell/Fault.js');
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    let broken = true;
    const Part = () => {
      if (broken) throw new Error('broken');
      return <p>The page</p>;
    };
    const page = () => (
      <div>
        <button type="button">Stop All</button>
        <Fault fallback={(again) => <PageFault again={again} />}>
          <Part />
        </Fault>
      </div>
    );
    await draw(desk(), page);
    expect(body.textContent).toContain('Stop All');
    expect(body.textContent).toContain('This page stopped working.');
    broken = false;
    await click(button('Open this page again'));
    expect(body.textContent).toContain('The page');

    broken = true;
    await draw(desk(), () => (
      <Fault key="window" fallback={() => <WindowFault />}>
        <Part />
      </Fault>
    ));
    const stop = find('Stop All', (e) => e.nodeName === 'BUTTON' && e.textContent.endsWith('Stop All'));
    const asked: string[] = [];
    let answer = () => {};
    core = (path) => (asked.push(path), new Promise((done) => (answer = () => done(Response.json({ ok: true, stops: [] })))));
    await click(stop);
    expect(body.textContent).toContain('Stop All sent. Waiting for the answer.');
    expect(body.textContent).toContain('raise Emergency');
    await act(async () => answer());
    expect(asked).toEqual(['/api/robot/stop-all']);
    expect(body.textContent).toContain('No match is running now. OpenArena does not control the robots.');
    quiet.mockRestore();
  });
});
