/**
 * What the desk puts on the big screens between matches: one item with an end,
 * a loaded match shown now, and which of two running matches a shared screen
 * follows. It lives in memory only, so a restart brings nothing back. The
 * order of the screens (surfaces/shared/screen-order.js) decides what may be
 * shown, here and on every screen.
 */

import { CROWD_FEATURES, crowdFeature, crowdOn, matchShort, rankPassSec, readCrowd, thanksCards, type CrowdId, type CrowdItem, type CrowdLive, type CrowdNow, type CrowdScreenNow, type CrowdSettings, type MatchRecord, type OpenArenaState, type ScreenBreak, type ScreenGroup, type ScreenSeen } from '@openarena/domain';
import type { AnyEnvelope } from '@openarena/event-log';
// @ts-ignore The screens are plain JavaScript; the core asks their own order.
import { screenOrder, waitingLoaded } from '../../../surfaces/shared/screen-order.js';
// @ts-ignore The same times as on the screens.
import { publicTimes } from '../../../surfaces/shared/next-rows.js';

/** An item with no length of its own: the desk is asked at 3:00, and with no answer it goes 20 seconds later. */
export const ASK_MS = 180_000;
export const ANSWER_MS = 20_000;

interface Shown {
  kind: string;
  record: MatchRecord | null;
  base: boolean;
}
type Order = (state: object, nowMs: number, opts: { fieldId: string | null }) => Shown;
type Waiting = (state: object, nowMs: number, fieldId: string | null) => Array<{ record: MatchRecord; takesMs: number | null }>;
type Times = (state: object, nowMs: number, fieldId: string | null) => Array<{ record: MatchRecord; atMs: number | null }>;

export interface CrowdDeps {
  state: () => OpenArenaState;
  /** The public state as the screens have it now, with `live`. */
  shown: (live: CrowdLive) => object;
  /** The saved settings of the event. */
  settings: () => unknown;
  plannedBreak: () => ScreenBreak | null;
  screens: () => ScreenSeen[];
  recent: () => readonly AnyEnvelope[];
  now: () => Date;
}

export type Pressed = { ok: true; item?: CrowdItem | null } | { ok: false; status: number; says: string };
const no = (says: string, status = 409): Pressed => ({ ok: false, status, says });

const without = (s: CrowdSettings, off: Iterable<CrowdId>): CrowdSettings => {
  const ids = [...off];
  return ids.length === 0 ? s : { ...s, on: { ...s.on, ...Object.fromEntries(ids.map((id) => [id, false])) } };
};

export class Crowd {
  #item: CrowdItem | null = null;
  #match: string | null = null;
  #running: string | null = null;
  /** Switched off by changes on their way to the disk, by change. */
  #waiting = new Map<object, CrowdId[]>();
  /** Switched off, but the disk refused it. */
  #unsaved = new Set<CrowdId>();
  #n = 0;
  #card = -1;
  #calls = new Set<() => void>();

  constructor(private readonly d: CrowdDeps) {}

  onEvent = (ev: AnyEnvelope): void => {
    const data = ev.data as { fieldId?: string };
    // A match that starts, or an emergency, ends an item for good.
    if (ev.type === 'emergency.raised' || (ev.type === 'match.started' && (!this.#item?.fieldId || this.#item.fieldId === data.fieldId))) this.#set(null);
  };

  /** What is still true of what the desk chose. */
  live(): CrowdLive {
    const { byKey } = this.d.state().matches;
    const is = (key: string | null, state: string) => (key !== null && byKey[key]?.state === state ? key : null);
    this.#match = is(this.#match, 'loaded');
    this.#running = is(this.#running, 'running');
    const item = this.#item;
    if (item && (item.until <= this.#now() || (item.id === 'breakClock' && !this.d.plannedBreak()))) this.#item = null;
    return { item: this.#item, match: this.#match, running: this.#running, off: [...new Set([...this.#unsaved, ...[...this.#waiting.values()].flat()])] };
  }

  /** Calls back at once when something changed here. */
  changed(call: () => void): () => void {
    this.#calls.add(call);
    return () => void this.#calls.delete(call);
  }

  screen(id: string): { name: string; group: ScreenGroup } | null {
    const s = this.settings().screens?.find((x) => x.id === id);
    return s ? { name: s.name, group: s.group } : null;
  }

  /** What a change starts from: the saved settings, and what the disk refused to switch off. */
  base(): CrowdSettings {
    return without(readCrowd(this.d.settings()), this.#unsaved);
  }

  /** What is in force. */
  settings(): CrowdSettings {
    return without(this.base(), [...this.#waiting.values()].flat());
  }

  /** Off takes effect here first, before `change` waits for the disk. */
  switchedOff(change: object, ids: CrowdId[]): void {
    if (ids.length === 0) return;
    this.#waiting.set(change, ids);
    if (this.#item && ids.includes(this.#item.id)) this.#item = null;
    this.#tell();
  }

  /** The change is over. Saved, the settings say what is off. Else it stays off here. */
  settled(change: object, how: 'saved' | 'notSaved' | 'refused'): void {
    if (how === 'saved') this.#unsaved.clear();
    if (how === 'notSaved') for (const id of this.#waiting.get(change) ?? []) this.#unsaved.add(id);
    this.#waiting.delete(change);
    this.#tell();
  }

  show(body: Record<string, unknown>): Pressed {
    const f = crowdFeature(String(body.id));
    if (!f?.show) return no('OpenArena does not know that feature.', 400);
    const target = this.#target(body.fieldId);
    if (target === undefined) return no('Choose a field of this event.', 400);
    const why = this.#cannot(f.id) ?? this.#late(body.seq) ?? this.#locked(target, body.anyway === true);
    if (why) return no(why);
    const now = this.#now();
    const cards = f.id === 'thanks' ? this.#cards() : [];
    if (f.id === 'thanks') this.#card = (this.#card + 1) % cards.length;
    const item: CrowdItem = {
      id: f.id,
      n: (this.#n = Math.max(this.#n + 1, now)),
      from: now,
      until: now + (this.#lengthSec(f.id) === null ? ASK_MS + ANSWER_MS : this.#lengthSec(f.id)! * 1000),
      ...(body.anyway === true ? { any: true as const } : {}),
      ...(target === null ? {} : { fieldId: target }),
      ...(f.id === 'thanks' ? { card: cards[this.#card]!.id } : {}),
    };
    this.#set(item);
    return { ok: true, item };
  }

  /** YES, KEEP IT: an item with no length of its own stays for another 3 minutes. */
  keep(body: Record<string, unknown>): Pressed {
    const { item } = this.live();
    if (!item || item.n !== body.n || crowdFeature(item.id)!.lengthSec !== null) return no('IT IS GONE ALREADY');
    this.#set({ ...item, until: this.#now() + ASK_MS + ANSWER_MS });
    return { ok: true, item: this.#item };
  }

  showMatch(body: Record<string, unknown>): Pressed {
    const r = this.d.state().matches.byKey[String(body.matchKey)];
    if (r?.state === 'running') return no(`${matchShort(r.match)} STARTED. IT HAS THE SCREEN`);
    if (r?.state !== 'loaded') return no('THAT MATCH IS NOT LOADED NOW');
    this.#match = r.match.matchKey;
    this.#set(null);
    return { ok: true };
  }

  follow(body: Record<string, unknown>): Pressed {
    const r = this.d.state().matches.byKey[String(body.matchKey)];
    if (r?.state !== 'running') return no('THAT MATCH IS NOT RUNNING NOW');
    this.#running = r.match.matchKey;
    this.#tell();
    return { ok: true };
  }

  /** The screens go by their own order again. The switches stay as they are. */
  normal(): Pressed {
    this.#match = null;
    this.#running = null;
    this.#set(null);
    return { ok: true };
  }

  /** What the CROWD page shows. */
  view(): CrowdNow {
    const live = this.live();
    const now = this.#now();
    const state = this.d.shown(live);
    const { matches, event, alerts, meta } = this.d.state();
    const fields = event.settings?.fields ?? [];
    const mains = this.d.screens().filter((s) => s.kind === 'display');
    const asked = [...new Set(mains.map((s) => s.field))].filter((f): f is string => fields.some((x) => x.fieldId === f));
    const shared = asked.length === 0 || mains.some((s) => s.field === null);
    const named = (r: MatchRecord) => ({ matchKey: r.match.matchKey, name: matchShort(r.match), fieldId: r.match.fieldId });
    return {
      now,
      seq: meta.lastSeq,
      emergency: alerts.emergency !== null,
      linked: this.#linked(),
      hold: this.d.state().hold !== null,
      live,
      settings: this.settings(),
      fields: fields.map((f) => ({ fieldId: f.fieldId, label: f.label })),
      break: this.d.plannedBreak(),
      ready: Object.fromEntries(CROWD_FEATURES.filter((f) => f.show).map((f) => [f.id, { sec: this.#lengthSec(f.id), why: this.#cannot(f.id) }])),
      running: Object.values(matches.byKey).filter((r) => r.state === 'running').map(named),
      loaded: Object.values(matches.byKey).filter((r) => r.state === 'loaded' && matches.onField[r.match.fieldId] === r.match.matchKey).map((r) => ({ ...named(r), since: Date.parse(r.since ?? '') || null })),
      seen: this.d.screens().filter((s) => s.kind === 'display' || s.kind === 'pit').map((s) => ({ ...s, ...(s.id ? this.screen(s.id) : null) })),
      screens: [...(shared ? [null] : []), ...asked].map((fieldId): CrowdScreenNow => {
        const o = (screenOrder as Order)(state, now, { fieldId });
        const wait = (waitingLoaded as Waiting)(state, now, fieldId)[0];
        const next = (publicTimes as Times)(state, now, fieldId)[0];
        return {
          fieldId,
          kind: o.kind,
          base: o.base,
          match: o.record ? named(o.record) : null,
          locked: this.#locked(fieldId, false),
          anyway: ['loaded', 'again'].includes(o.kind) && this.#locked(fieldId, true) === null,
          takes: wait ? { name: matchShort(wait.record.match), sec: wait.takesMs === null ? null : Math.max(0, Math.round(wait.takesMs / 1000)) } : null,
          freeSec: wait ? (wait.takesMs === null ? null : Math.max(0, Math.round(wait.takesMs / 1000))) : next?.atMs == null ? null : Math.max(0, Math.round((next.atMs - now) / 1000)),
        };
      }),
    };
  }

  #now = (): number => this.d.now().getTime();
  #linked = (): boolean => this.d.state().mode.fieldMode === 'linked';
  #cards = () => thanksCards(this.settings(), this.d.state().teams.order.length);

  #lengthSec(id: CrowdId): number | null {
    return id === 'rankings' ? rankPassSec(this.d.state().rankings.standings?.rows.length ?? 0) : crowdFeature(id)!.lengthSec;
  }

  #target(v: unknown): string | null | undefined {
    if (v === undefined || v === null) return null;
    return this.d.state().event.settings?.fields.some((f) => f.fieldId === v) ? String(v) : undefined;
  }

  /** Why a feature has nothing to show, or null. */
  #cannot(id: CrowdId): string | null {
    if (!crowdOn(this.settings(), id)) return 'TURN IT ON FIRST';
    if (id === 'rankings' && !this.d.state().rankings.standings?.rows.length) return 'NO RANKINGS YET';
    if (id === 'thanks' && this.#cards().length === 0) return 'EVERY CARD IS OFF';
    if (id === 'breakClock' && !this.d.plannedBreak()) return 'NO BREAK IS ON';
    return null;
  }

  /** A press made before a match started or a message went up, which came in after it. */
  #late(seq: unknown): string | null {
    if (typeof seq !== 'number') return 'Reload this page and try again.';
    const events = this.d.recent();
    for (let i = events.length - 1; i >= 0 && events[i]!.seq > seq; i -= 1) {
      const ev = events[i]!;
      const r = this.d.state().matches.byKey[(ev.data as { matchKey?: string }).matchKey ?? ''];
      if (ev.type === 'match.started') return `NOT SHOWN, ${r ? matchShort(r.match) : 'A MATCH'} STARTED`;
      if (ev.type === 'emergency.raised') return 'NOT SHOWN, AN EMERGENCY MESSAGE WENT UP';
    }
    return null;
  }

  /** What has the screen that no item may cover, or null. */
  #locked(fieldId: string | null, anyway: boolean): string | null {
    if (this.d.state().alerts.emergency) return 'LOCKED: EMERGENCY MESSAGE';
    if (this.#linked()) return 'LOCKED: THE OFFICIAL SYSTEM HAS THE SCREEN';
    // As it is without an item, so a second one may take the place of the first.
    const o = (screenOrder as Order)(this.d.shown({ ...this.live(), item: null }), this.#now(), { fieldId });
    const name = o.record ? matchShort(o.record.match) : '';
    if (o.kind === 'match') {
      const running = Object.values(this.d.state().matches.byKey).filter((r) => r.state === 'running' && (!fieldId || r.match.fieldId === fieldId));
      return running.length > 1 ? `LOCKED: ${running.length} MATCHES RUNNING` : `LOCKED: ${name} HAS THE SCREEN`;
    }
    if (o.kind === 'result' && !o.base) return `LOCKED: RESULT OF ${name}`;
    if (o.kind === 'selection') return 'LOCKED: ALLIANCE SELECTION';
    if (!anyway && o.kind === 'loaded') return `LOCKED: ${name} IS LOADED`;
    if (!anyway && o.kind === 'again') return `LOCKED: ${name} IS PLAYED AGAIN`;
    return null;
  }

  #set(item: CrowdItem | null): void {
    this.#item = item;
    this.#tell();
  }

  #tell(): void {
    for (const call of [...this.#calls]) call();
  }
}
