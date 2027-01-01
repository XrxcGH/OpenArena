/**
 * The desktop Stop All key: one OS-wide hotkey, read by the Electron main
 * process, that POSTs Stop All to the core over loopback. It works with
 * OpenArena behind other windows or minimized. It is an extra path: the
 * on-screen Stop All button stays the main one.
 *
 * Only F13 to F24 are allowed (no keyboard has them; program a USB button or
 * a foot switch to send one). A global hotkey takes its key from every
 * program, OpenArena included, so every in-window OpenArena shortcut is on
 * RESERVED_ACCELERATORS and refused by name. The key is opt-in: learned,
 * tested without sending, then armed. Pure logic; main.ts wires it to
 * globalShortcut, IPC, and fetch.
 */

export interface KeyInput {
  code: string;
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
  meta?: boolean;
}

export type AcceleratorResult = { ok: true; accelerator: string } | { ok: false; says: string };

export const ALLOWED_KEYS: readonly string[] = Array.from({ length: 12 }, (_, i) => `F${13 + i}`);

/** Every in-window OpenArena shortcut. A global hotkey would take these from OpenArena itself. */
export const RESERVED_ACCELERATORS: readonly string[] = [
  'N',
  'Shift+A',
  'Ctrl+Enter',
  'Shift+/',
  'Ctrl+=',
  'Ctrl+Shift+=',
  'Ctrl+-',
  'Ctrl+Shift+-',
  'Ctrl+0',
  'Ctrl+O',
  'Ctrl+Shift+P',
  'Ctrl+Z',
  'Ctrl+Y',
  'Ctrl+X',
  'Ctrl+C',
  'Ctrl+V',
  'Ctrl+A',
  'Alt',
  'Escape',
];

/** Combos Windows keeps for itself. */
const WINDOWS_KEEPS: readonly string[] = ['Ctrl+Alt+Delete', 'Ctrl+Shift+Escape', 'Ctrl+Alt+Tab', 'Alt+Tab', 'Alt+F4', 'Ctrl+Escape'];

export const SAYS = {
  typing: 'That key is for typing. Use F13 to F24: program a USB button or foot switch to send one.',
  windows: 'Windows keeps that key for itself. Pick another key.',
  reserved: 'OpenArena uses that key. Pick another key.',
  modifiers: 'Use F13 to F24 alone, with no Ctrl, Alt, Shift, or Windows key.',
  other: 'Use F13 to F24 for the Stop All key. Program a USB button or foot switch to send one.',
  unknown: 'OpenArena did not recognize that key. Use F13 to F24.',
} as const;

const NAMED: Record<string, string> = {
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Space: 'Space',
  Escape: 'Escape',
  Tab: 'Tab',
  Delete: 'Delete',
  Backspace: 'Backspace',
  Equal: '=',
  Minus: '-',
  Slash: '/',
  Backslash: '\\',
  Comma: ',',
  Period: '.',
  Semicolon: ';',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
  Backquote: '`',
};

/** The Electron key name for a KeyboardEvent.code: KeyS gives S, Digit1 gives 1, F13 gives F13. */
export function keyName(code: string): string | null {
  let m = /^Key([A-Z])$/.exec(code);
  if (m) return m[1]!;
  m = /^(?:Digit|Numpad)([0-9])$/.exec(code);
  if (m) return m[1]!;
  m = /^F([1-9]|1[0-9]|2[0-4])$/.exec(code);
  if (m) return code;
  if (code === 'AltLeft' || code === 'AltRight') return 'Alt';
  return NAMED[code] ?? null;
}

/** The accelerator a learned key would register, or why it cannot be the Stop All key. */
export function acceleratorFrom(input: KeyInput): AcceleratorResult {
  const key = keyName(input.code);
  if (!key) return { ok: false, says: SAYS.unknown };
  const mods = [input.ctrl ? 'Ctrl' : null, input.alt && key !== 'Alt' ? 'Alt' : null, input.shift ? 'Shift' : null, input.meta ? 'Super' : null].filter(Boolean) as string[];
  const accelerator = [...mods, key].join('+');
  if (input.meta || WINDOWS_KEEPS.includes(accelerator)) return { ok: false, says: SAYS.windows };
  if (RESERVED_ACCELERATORS.includes(accelerator)) return { ok: false, says: SAYS.reserved };
  if (ALLOWED_KEYS.includes(key)) return mods.length === 0 ? { ok: true, accelerator } : { ok: false, says: SAYS.modifiers };
  if (mods.length === 0 || (mods.length === 1 && mods[0] === 'Shift')) return { ok: false, says: SAYS.typing };
  return { ok: false, says: SAYS.other };
}

/** True for a saved accelerator this build still allows. */
export function isAllowedAccelerator(a: unknown): a is string {
  return typeof a === 'string' && ALLOWED_KEYS.includes(a);
}

/** ui.json holds the theme and the Stop All key; a write merges, so saving the theme never drops the key. */
export function mergeUiJson(existing: string | null, patch: Record<string, unknown>): string {
  let base: Record<string, unknown> = {};
  try {
    const v = JSON.parse(existing ?? '') as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) base = v as Record<string, unknown>;
  } catch {
    base = {};
  }
  const next: Record<string, unknown> = { ...base, ...patch };
  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
  return JSON.stringify(next);
}

/** The armed key saved in ui.json, if it is still allowed. */
export function savedStopKey(text: string | null): string | null {
  try {
    const v = (JSON.parse(text ?? '') as { stopKey?: unknown }).stopKey;
    return isAllowedAccelerator(v) ? v : null;
  } catch {
    return null;
  }
}

export const CORE_UNREACHABLE = 'Stop All could not reach the OpenArena core. Call for the team STOP and a staff power cut.';
export { SEND_TIMEOUT_MS, STOP_ALL_WAITING } from './stopLoop.js';
export const DEBOUNCE_MS = 500;

export interface SendResult {
  ok: boolean;
  says: string;
}

/** OpenArena drives one robot at most, so the drivers always stop the others. */
const TELL_DRIVERS = 'Tell every drive team to stop its robot now.';

/** The sentence for the core's answer to a Stop All from the desk key, or from the button (null). Never says a robot stopped: the tiles show that. */
export function stopAllOutcome(accelerator: string | null, status: number, body: unknown): SendResult {
  const b = (body ?? {}) as { ok?: unknown; says?: unknown; stops?: Array<{ queued?: unknown; says?: unknown }>; aborted?: unknown; waits?: { saved?: unknown; says?: unknown }; later?: unknown; stopped?: unknown; note?: unknown };
  const from = accelerator ? `from the desk key (${accelerator})` : 'from the button';
  const press = accelerator ? 'the key' : 'the button';
  // The core names the matches it stopped, and says when one was over already or came later.
  const names = typeof b.stopped === 'string' && b.stopped ? `${b.stopped} stopped.` : '';
  const matches = [names, typeof b.note === 'string' ? b.note : ''].filter(Boolean).join(' ');
  if (status < 200 || status >= 300 || b.ok === false) return { ok: false, says: typeof b.says === 'string' && b.says ? `${b.says} ${CORE_UNREACHABLE}` : CORE_UNREACHABLE };
  if (b.later === true) return { ok: false, says: `Stop All ${from} arrived late.${Array.isArray(b.aborted) && b.aborted.length > 0 ? ` ${names || `It stopped what ran when you pressed ${press}.`}` : ''} What runs now started after you pressed ${press}, so it was not stopped. To stop it, press ${press} again.` };
  const stops = Array.isArray(b.stops) ? b.stops : [];
  const refused = stops.filter((s) => s && s.queued === false).map((s) => String(s.says ?? ''));
  // The Events home, while an event with a running match waits to open.
  if (stops.length === 0 && typeof b.waits?.says === 'string') return b.waits.saved === false ? { ok: false, says: b.waits.says } : { ok: true, says: `Stop All sent ${from}. ${b.waits.says}` };
  // No robot linked (always so on an FRC event): never point anyone at robot tiles.
  if (stops.length === 0) return { ok: true, says: `Stop All sent ${from}. ${matches || 'Any running match is stopped.'} OpenArena does not control the robots. ${TELL_DRIVERS}` };
  if (refused.length > 0) return { ok: false, says: `Stop All sent ${from}, but OpenArena could not send STOP to every robot: ${refused.join(' ')} Call for the team STOP.${matches ? ` ${matches}` : ''} ${TELL_DRIVERS}` };
  return { ok: true, says: `Stop All sent ${from}. Watch each robot tile.${matches ? ` ${matches}` : ''} ${TELL_DRIVERS}` };
}

export type StopKeyState = 'off' | 'testing' | 'armed' | 'refused';

export interface StopKeySnapshot {
  state: StopKeyState;
  accelerator: string | null;
  says: string | null;
}

export type StopKeyPress = { mode: 'test'; accelerator: string; focused: boolean; at: number } | { mode: 'armed'; accelerator: string; focused: boolean; at: number; ok: boolean; says: string; wait?: 'waiting' | 'over' };

export interface StopKeyDeps {
  /** globalShortcut.register: false when another program owns the key. */
  register(accelerator: string, onPress: () => void): boolean;
  unregister(accelerator: string): void;
  /** Sends Stop All to the core until it answers (stopSend.ts). `waiting` is called when it has not yet. Never throws. */
  send(accelerator: string, waiting: (r: SendResult) => void): Promise<SendResult>;
  focused(): boolean;
  now(): number;
  /** Milliseconds on a clock that nobody can set: setting the computer clock back must not make a press look like a repeat. */
  elapsed(): number;
  /** Every press, test or armed, for the renderer, the notification, and the beep. */
  onPress(press: StopKeyPress): void;
  /** Saves the armed key (or null) to ui.json. */
  save(accelerator: string | null): void;
}

/** off, testing (presses show, never send), armed (presses send Stop All), or refused (another program owns the key). */
export class StopKeyMachine {
  #state: StopKeyState = 'off';
  #accelerator: string | null = null;
  #says: string | null = null;
  #lastPress = -Infinity;

  constructor(private readonly deps: StopKeyDeps) {}

  snapshot(): StopKeySnapshot {
    return { state: this.#state, accelerator: this.#accelerator, says: this.#says };
  }

  /** Validates a learned key and registers it in test mode. */
  learn(input: KeyInput): StopKeySnapshot {
    const r = acceleratorFrom(input);
    if (!r.ok) {
      this.#release();
      this.#set('refused', null, r.says);
      return this.snapshot();
    }
    this.#release();
    if (!this.#register(r.accelerator)) return this.snapshot();
    this.#set('testing', r.accelerator, null);
    return this.snapshot();
  }

  /** Arms the tested key and saves it. */
  arm(): StopKeySnapshot {
    if (this.#state !== 'testing' && this.#state !== 'armed') return this.snapshot();
    this.#set('armed', this.#accelerator, null);
    this.deps.save(this.#accelerator);
    return this.snapshot();
  }

  /** Back to testing from armed, so presses show without sending. */
  test(): StopKeySnapshot {
    if (this.#state !== 'armed') return this.snapshot();
    this.#set('testing', this.#accelerator, null);
    this.deps.save(null);
    return this.snapshot();
  }

  off(): StopKeySnapshot {
    this.#release();
    this.#set('off', null, null);
    this.deps.save(null);
    return this.snapshot();
  }

  /** At app start: re-arms the saved key, or says why it cannot. */
  restore(accelerator: string | null): StopKeySnapshot {
    if (!isAllowedAccelerator(accelerator)) return this.snapshot();
    if (this.#register(accelerator)) this.#set('armed', accelerator, null);
    return this.snapshot();
  }

  /** The registered key's handler. Presses within the debounce window count once. */
  async press(): Promise<void> {
    const accelerator = this.#accelerator;
    if (!accelerator || (this.#state !== 'testing' && this.#state !== 'armed')) return;
    const elapsed = this.deps.elapsed();
    if (elapsed - this.#lastPress < DEBOUNCE_MS) return;
    this.#lastPress = elapsed;
    const at = this.deps.now();
    const focused = this.deps.focused();
    if (this.#state === 'testing') return this.deps.onPress({ mode: 'test', accelerator, focused, at });
    let waited = false;
    const r = await this.deps.send(accelerator, (w) => {
      waited = true;
      this.deps.onPress({ mode: 'armed', accelerator, focused, at, ok: w.ok, says: w.says, wait: 'waiting' });
    });
    this.deps.onPress({ mode: 'armed', accelerator, focused, at, ok: r.ok, says: r.says, ...(waited ? { wait: 'over' as const } : {}) });
  }

  #register(accelerator: string): boolean {
    let ok = false;
    try {
      ok = this.deps.register(accelerator, () => void this.press());
    } catch {
      ok = false;
    }
    if (!ok) {
      this.#set('refused', null, `Another program already uses ${accelerator}. Pick another key.`);
      return false;
    }
    this.#accelerator = accelerator;
    return true;
  }

  #release(): void {
    if (this.#accelerator) this.deps.unregister(this.#accelerator);
    this.#accelerator = null;
  }

  #set(state: StopKeyState, accelerator: string | null, says: string | null): void {
    this.#state = state;
    this.#accelerator = accelerator;
    this.#says = says;
  }
}
