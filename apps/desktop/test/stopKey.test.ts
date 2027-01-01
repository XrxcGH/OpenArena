import { describe, expect, it } from 'vitest';
import { RESERVED_ACCELERATORS, SAYS, StopKeyMachine, acceleratorFrom, mergeUiJson, savedStopKey, stopAllOutcome, type StopKeyPress } from '../src/stopKey.js';

describe('the desktop Stop All key', () => {
  it('allows F13 to F24 alone', () => {
    for (let n = 13; n <= 24; n++) expect(acceleratorFrom({ code: `F${n}` })).toEqual({ ok: true, accelerator: `F${n}` });
  });

  it('refuses typing keys, Windows keys, OpenArena keys, and chords, each with its sentence', () => {
    expect(acceleratorFrom({ code: 'KeyA' })).toEqual({ ok: false, says: SAYS.typing });
    expect(acceleratorFrom({ code: 'Space' })).toEqual({ ok: false, says: SAYS.typing });
    expect(acceleratorFrom({ code: 'Enter' })).toEqual({ ok: false, says: SAYS.typing });
    expect(acceleratorFrom({ code: 'F5' })).toEqual({ ok: false, says: SAYS.typing });
    expect(acceleratorFrom({ code: 'Escape' })).toEqual({ ok: false, says: SAYS.reserved });
    expect(acceleratorFrom({ code: 'KeyN' })).toEqual({ ok: false, says: SAYS.reserved });
    expect(acceleratorFrom({ code: 'KeyA', shift: true })).toEqual({ ok: false, says: SAYS.reserved });
    expect(acceleratorFrom({ code: 'Enter', ctrl: true })).toEqual({ ok: false, says: SAYS.reserved });
    expect(acceleratorFrom({ code: 'KeyP', ctrl: true, shift: true })).toEqual({ ok: false, says: SAYS.reserved });
    expect(acceleratorFrom({ code: 'KeyO', ctrl: true })).toEqual({ ok: false, says: SAYS.reserved });
    expect(acceleratorFrom({ code: 'Equal', ctrl: true })).toEqual({ ok: false, says: SAYS.reserved });
    expect(acceleratorFrom({ code: 'Delete', ctrl: true, alt: true })).toEqual({ ok: false, says: SAYS.windows });
    expect(acceleratorFrom({ code: 'Escape', ctrl: true, shift: true })).toEqual({ ok: false, says: SAYS.windows });
    expect(acceleratorFrom({ code: 'Tab', ctrl: true, alt: true })).toEqual({ ok: false, says: SAYS.windows });
    expect(acceleratorFrom({ code: 'KeyS', meta: true })).toEqual({ ok: false, says: SAYS.windows });
    expect(acceleratorFrom({ code: 'F13', meta: true })).toEqual({ ok: false, says: SAYS.windows });
    expect(acceleratorFrom({ code: 'KeyS', ctrl: true, alt: true })).toEqual({ ok: false, says: SAYS.other });
    expect(acceleratorFrom({ code: 'F5', ctrl: true, shift: true })).toEqual({ ok: false, says: SAYS.other });
    expect(acceleratorFrom({ code: 'F13', ctrl: true })).toEqual({ ok: false, says: SAYS.modifiers });
    expect(acceleratorFrom({ code: 'ControlLeft', ctrl: true })).toEqual({ ok: false, says: SAYS.unknown });
  });

  it('reserves every in-window shortcut the match keys and the shell use', () => {
    for (const a of ['N', 'Shift+A', 'Ctrl+Enter', 'Shift+/', 'Ctrl+=', 'Ctrl+-', 'Ctrl+0', 'Ctrl+O', 'Ctrl+Shift+P']) expect(RESERVED_ACCELERATORS).toContain(a);
  });

  it('merges ui.json, so saving the theme keeps the key', () => {
    const withKey = mergeUiJson(JSON.stringify({ theme: 'dark', colors: 'iris' }), { stopKey: 'F13' });
    const themed = mergeUiJson(withKey, { theme: 'light', colors: 'graphite' });
    expect(JSON.parse(themed)).toEqual({ theme: 'light', colors: 'graphite', stopKey: 'F13' });
    expect(savedStopKey(themed)).toBe('F13');
    expect(JSON.parse(mergeUiJson('not json', { theme: 'dark' }))).toEqual({ theme: 'dark' });
    expect(savedStopKey(JSON.stringify({ stopKey: 'Ctrl+Alt+S' }))).toBeNull();
    expect(savedStopKey(mergeUiJson(withKey, { stopKey: null }))).toBeNull();
  });

  it('says what the core answered, and never that a robot stopped', () => {
    expect(stopAllOutcome('F13', 200, { ok: true, stops: [{ queued: true, says: 'STOP sent.' }] })).toEqual({ ok: true, says: 'Stop All sent from the desk key (F13). Watch each robot tile. Tell every drive team to stop its robot now.' });
    // No robot connected (always so on an FRC event): never points at robot tiles.
    expect(stopAllOutcome('F13', 200, { ok: true, stops: [] })).toEqual({ ok: true, says: 'Stop All sent from the desk key (F13). Any running match is stopped. OpenArena does not control the robots. Tell every drive team to stop its robot now.' });
    // On the Events home: what the press does to the match of the event that waits to open.
    expect(stopAllOutcome('F13', 200, { ok: true, stops: [], waits: { saved: true, says: 'It stops Practice 1 in Shop A as soon as that event opens again.' } })).toEqual({ ok: true, says: 'Stop All sent from the desk key (F13). It stops Practice 1 in Shop A as soon as that event opens again.' });
    expect(stopAllOutcome('F13', 200, { ok: true, stops: [], saved: false, waits: { saved: false, says: 'This Stop All is not saved.' } })).toEqual({ ok: false, says: 'This Stop All is not saved.' });
    expect(stopAllOutcome('F13', 200, { ok: true, stops: [{ queued: false, says: 'Red 1 is not linked.' }] }).ok).toBe(false);
    expect(stopAllOutcome('F13', 403, { ok: false, says: 'No.' }).says).toContain('Call for the team STOP');
    expect(stopAllOutcome('F13', 0, null).ok).toBe(false);
    // A copy that came after a restart, with only a later match to stop.
    expect(stopAllOutcome('F13', 200, { ok: true, stops: [], aborted: [], later: true })).toMatchObject({ ok: false, says: expect.stringContaining('press the key again') });
    // It stopped the match of the press, and a later one runs on another field.
    const both = stopAllOutcome('F13', 200, { ok: true, stops: [], aborted: ['Q1'], later: true });
    expect(both).toMatchObject({ ok: false, says: expect.stringContaining('It stopped what ran when you pressed the key.') });
    expect(both.says).toContain('press the key again');
    // The core names what it stopped, and what was over already.
    expect(stopAllOutcome('F13', 200, { ok: true, stops: [], aborted: ['qm1'], stopped: 'Qualification 1' }).says).toBe('Stop All sent from the desk key (F13). Qualification 1 stopped. OpenArena does not control the robots. Tell every drive team to stop its robot now.');
    expect(stopAllOutcome('F13', 200, { ok: true, stops: [{ queued: true }], aborted: [], note: 'Qualification 1 was over.' }).says).toBe('Stop All sent from the desk key (F13). Watch each robot tile. Qualification 1 was over. Tell every drive team to stop its robot now.');
    expect(stopAllOutcome('F13', 200, { ok: true, stops: [], aborted: ['qm1'], stopped: 'Qualification 1', later: true }).says).toContain('Qualification 1 stopped. What runs now');
  });
});

function rig(registerOk = true) {
  const registered = new Map<string, () => void>();
  const presses: StopKeyPress[] = [];
  const saved: Array<string | null> = [];
  let sends = 0;
  let t = 1000;
  let set = 0;
  const m = new StopKeyMachine({
    register: (a, cb) => {
      if (!registerOk) return false;
      registered.set(a, cb);
      return true;
    },
    unregister: (a) => void registered.delete(a),
    send: async (a) => {
      sends++;
      return { ok: true, says: `sent ${a}` };
    },
    focused: () => false,
    now: () => t + set,
    elapsed: () => t,
    onPress: (p) => void presses.push(p),
    save: (a) => void saved.push(a),
  });
  return { m, registered, presses, saved, sends: () => sends, advance: (ms: number) => (t += ms), setClock: (by: number) => (set += by) };
}

describe('the Stop All key state machine', () => {
  it('never sends while testing', async () => {
    const r = rig();
    expect(r.m.learn({ code: 'F13' }).state).toBe('testing');
    expect(r.registered.has('F13')).toBe(true);
    await r.m.press();
    expect(r.sends()).toBe(0);
    expect(r.presses).toEqual([{ mode: 'test', accelerator: 'F13', focused: false, at: 1000 }]);
    expect(r.saved).toEqual([]);
  });

  it('sends once armed, and saves the key', async () => {
    const r = rig();
    r.m.learn({ code: 'F13' });
    expect(r.m.arm().state).toBe('armed');
    expect(r.saved).toEqual(['F13']);
    await r.m.press();
    expect(r.sends()).toBe(1);
    expect(r.presses.at(-1)).toMatchObject({ mode: 'armed', ok: true });
  });

  it('tells the person at once when a press waits for its answer, and again when it is done', async () => {
    const presses: StopKeyPress[] = [];
    const m = new StopKeyMachine({
      register: () => true,
      unregister: () => {},
      send: async (_a, waiting) => {
        waiting({ ok: false, says: 'not yet' });
        return { ok: true, says: 'done' };
      },
      focused: () => true,
      now: () => 1000,
      elapsed: () => 1000,
      onPress: (p) => void presses.push(p),
      save: () => {},
    });
    m.learn({ code: 'F13' });
    m.arm();
    await m.press();
    expect(presses).toMatchObject([{ ok: false, says: 'not yet', wait: 'waiting' }, { ok: true, says: 'done', wait: 'over' }]);
  });

  it('counts presses within 500 ms once', async () => {
    const r = rig();
    r.m.learn({ code: 'F14' });
    r.m.arm();
    await r.m.press();
    r.advance(499);
    await r.m.press();
    expect(r.sends()).toBe(1);
    r.advance(1);
    await r.m.press();
    expect(r.sends()).toBe(2);
  });

  it('counts a press after the computer clock was set back', async () => {
    const r = rig();
    r.m.learn({ code: 'F14' });
    r.m.arm();
    await r.m.press();
    r.setClock(-600_000);
    r.advance(1000);
    await r.m.press();
    expect(r.sends()).toBe(2);
    expect(r.presses.at(-1)!.at).toBe(1000 - 600_000 + 1000);
  });

  it('is refused when another program owns the key', () => {
    const r = rig(false);
    expect(r.m.learn({ code: 'F13' })).toEqual({ state: 'refused', accelerator: null, says: 'Another program already uses F13. Pick another key.' });
    expect(r.m.restore('F13').state).toBe('refused');
  });

  it('refuses a disallowed key without registering anything', () => {
    const r = rig();
    expect(r.m.learn({ code: 'KeyS', ctrl: true, alt: true })).toMatchObject({ state: 'refused', says: SAYS.other });
    expect(r.registered.size).toBe(0);
  });

  it('restores an armed key at start, and turns off cleanly', async () => {
    const r = rig();
    expect(r.m.restore('F20').state).toBe('armed');
    expect(r.m.restore('Ctrl+Alt+S').state).toBe('armed');
    expect(r.m.off()).toEqual({ state: 'off', accelerator: null, says: null });
    expect(r.registered.size).toBe(0);
    expect(r.saved.at(-1)).toBeNull();
    await r.m.press();
    expect(r.sends()).toBe(0);
  });

  it('a new key replaces the old one', () => {
    const r = rig();
    r.m.learn({ code: 'F13' });
    r.m.learn({ code: 'F15' });
    expect([...r.registered.keys()]).toEqual(['F15']);
  });
});
