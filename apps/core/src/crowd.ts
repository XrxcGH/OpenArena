/**
 * What the desk puts on the big screens between matches: one item with an end,
 * a loaded match shown now, and which of two running matches a shared screen
 * follows. It lives in memory only, so a restart brings nothing back. The marks
 * of the autopilot (autopilot.ts) are saved, and count here from the press on. The
 * order of the screens (surfaces/shared/screen-order.js) decides what may be
 * shown, here and on every screen.
 */

import { CROWD_FEATURES, bestIsToday, changeCrowd, crowdFeature, crowdOn, matchShort, rankPassSec, readCrowd, BEST_FROM_MATCHES, isPracticeMatch, newestStart, thanksCards, type BestOfDay, type CrowdId, type CrowdItem, type CrowdLive, type CrowdNow, type CrowdScreenNow, type CrowdStrip, type CrowdSettings, type MatchRecord, type OpenArenaState, type ScreenBreak, type ScreenGroup, type ScreenSeen } from '@openarena/domain';
import type { AnyEnvelope } from '@openarena/event-log';
import { LastRaised, eventDay, marksOn, type EventDay, type Marks } from './auto-marks.js';
import type { PlanParts } from './auto-facts.js';
import { Autopilot } from './autopilot.js';
// @ts-ignore The screens are plain JavaScript; the core asks their own order.
import { screenOrder, waitingLoaded } from '../../../surfaces/shared/screen-order.js';
// @ts-ignore The same times as on the screens.
import { publicTimes } from '../../../surfaces/shared/next-rows.js';

/** A match as the Crowd page and the strip say it: in capitals, as their labels are, also the title of a fun match. */
const shortName = (m: Parameters<typeof matchShort>[0]): string => matchShort(m).toUpperCase();

/** An item with no length of its own: the desk is asked at 3:00, and with no answer it goes 20 seconds later. */
export const ASK_MS = 180_000;
export const ANSWER_MS = 20_000;
/** How long each screen shows its own name after FIND A SCREEN. */
export const FIND_MS = 10_000;

interface Shown {
  kind: string;
  record: MatchRecord | null;
  base: boolean;
  item: CrowdItem | null;
  auto: { base: string } | null;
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
  /** What the saved day plan says about the parts of the day. */
  plan?: () => PlanParts | null;
  /** A clock that nobody sets. Without one a jump of the clock is not seen. */
  steady?: () => number;
  /** Whether a robot may move now, and whether robot control is on. */
  robot?: () => { on: boolean; driving: boolean };
  /** The limit for one look of the autopilot, for tests. */
  lookMs?: number;
}

/** The clock was set, by more than anybody would to keep it right. */
const JUMP_MS = 120_000;
/** The screens have these for a match: a strip that asks would be in the way. */
const PLAYING = new Set(['running', 'aborted', 'scoring', 'underReview', 'committed']);
const MARKS = ['autopilot', 'pausedAt', 'resumedAt', 'heldAt', 'ceremonyAt', 'heldStarts', 'ceremonyStarts'] as const;

/** `save`: it changed a mark, which the disk must have too. */
export type Pressed = { ok: true; item?: CrowdItem | null; save?: true } | { ok: false; status: number; says: string };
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
  #findUntil = 0;
  /** The marks as they are now, while the disk does not have them. */
  #marks: Pick<CrowdSettings, (typeof MARKS)[number]> | null = null;
  /** The marks from before each change that is on its way. */
  #marking = new Map<object, Pick<CrowdSettings, (typeof MARKS)[number]> | null>();
  #raised: LastRaised;
  #day: (EventDay & { tz: string | null }) | null = null;
  #apart: number | null = null;
  #jumped = false;
  #soon = false;
  readonly auto: Autopilot;

  constructor(private readonly d: CrowdDeps) {
    this.#raised = new LastRaised(d.recent);
    this.auto = new Autopilot({
      state: d.state,
      shown: (live) => d.shown(live),
      settings: () => this.settings(),
      chosen: () => this.#chosen(),
      marks: () => this.marks(),
      day: () => this.#today(),
      plan: () => d.plan?.() ?? null,
      now: () => this.#now(),
      card: () => this.#nextCard(),
      tell: () => this.#tell(),
      ...(d.robot ? { robot: d.robot } : {}),
      ...(d.lookMs ? { lookMs: d.lookMs } : {}),
    });
  }

  /** Once a second, and soon after each event. Never in the way of one. */
  tick = (): void => {
    this.#clockSet();
    this.auto.tick();
  };

  onEvent = (ev: AnyEnvelope): void => {
    const data = ev.data as { fieldId?: string };
    // A match that starts, or an emergency, ends an item for good.
    if (!this.#soon) {
      this.#soon = true;
      setImmediate(() => {
        this.#soon = false;
        this.tick();
      });
    }
    if (ev.type === 'emergency.raised' || (ev.type === 'match.started' && (!this.#item?.fieldId || this.#item.fieldId === data.fieldId))) this.#set(null);
  };

  /** What the screens get: what is still true of what the desk chose, and what the autopilot did. */
  live(): CrowdLive {
    const auto = this.auto.chose();
    const breaks = this.#breaks();
    return { ...this.#chosen(), ...(auto ? { auto } : {}), ...(breaks.length > 0 ? { breaks } : {}) };
  }

  /** The planned breaks, so no screen names a match time inside one. A plan that cannot be read must never stop a screen. */
  #breaks(): Array<{ from: number; to: number }> {
    try {
      // Whole minutes, as the break on the screens ends.
      return (this.d.plan?.()?.breaks ?? []).map((b) => ({ from: b.from, to: Math.ceil(b.to / 60_000 - 1e-6) * 60_000 })).sort((a, b) => a.from - b.from);
    } catch {
      return [];
    }
  }

  #chosen(): CrowdLive {
    const { byKey } = this.d.state().matches;
    const is = (key: string | null, state: string) => (key !== null && byKey[key]?.state === state ? key : null);
    this.#match = is(this.#match, 'loaded');
    this.#running = is(this.#running, 'running');
    const { ceremony } = this.marks();
    const item = this.#item;
    if (item && (item.until <= this.#now() || (item.id === 'breakClock' && !this.d.plannedBreak()))) this.#item = null;
    return { item: this.#item, match: this.#match, running: this.#running, off: [...new Set([...this.#unsaved, ...[...this.#waiting.values()].flat()])], ...(ceremony === null ? {} : { ceremony: { starts: this.base().ceremonyStarts ?? 0 } }) };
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
    const saved = readCrowd(this.d.settings());
    return without(this.#marks ? readCrowd({ ...saved, ...Object.fromEntries(MARKS.map((k) => [k, undefined])), ...this.#marks }) : saved, this.#unsaved);
  }

  /** What is in force. */
  settings(): CrowdSettings {
    return without(this.base(), [...this.#waiting.values()].flat());
  }

  /** The marks that count now. */
  marks(): Marks {
    return marksOn(this.base(), this.d.state(), this.#raised.at(), this.#today());
  }

  /** Whether the event is on a new day. */
  #today(): EventDay {
    const now = this.#now();
    const tz = this.d.state().event.settings?.timeZone ?? null;
    if (!this.#day || this.#day.tz !== tz || now < this.#day.from || now >= this.#day.to) this.#day = { ...eventDay(now, tz), tz };
    return this.#day;
  }

  /** PAUSE, HELD, a ceremony, and AUTOPILOT itself take effect here first. Null, or why not. */
  mark(change: object, wanted: Record<string, unknown>): string | null {
    if (wanted.ceremony === true) {
      if (this.#linked()) return 'LOCKED: THE OFFICIAL SYSTEM HAS THE SCREEN';
      if (this.d.state().playoffs?.selection.status === 'open') return 'LOCKED: ALLIANCE SELECTION';
      const r = Object.values(this.d.state().matches.byKey).find((x) => x.state === 'running');
      if (r) return `NOT STARTED, ${shortName(r.match)} IS RUNNING`;
      [this.#item, this.#match] = [null, null];
    }
    this.#marking.set(change, this.#marks);
    this.#mark(wanted);
    // RESUME starts the pages anew too: after the clock was turned back, what the autopilot remembers is all in the future.
    if (wanted.autopilot !== undefined || wanted.pause === false) this.auto.again();
    if (wanted.pause === false) this.#jumped = false;
    this.auto.tick();
    this.#tell();
    return null;
  }

  /** Whether `mark` took it. */
  marked = (change: object): boolean => this.#marking.has(change);

  #mark(wanted: object): void {
    // RESUME counts from after the message it answers, also when the clock was turned back.
    const r = changeCrowd(this.base(), wanted, Math.max(this.#now(), (wanted as { pause?: boolean }).pause === false ? (this.#raised.at() ?? 0) : 0), this.#starts());
    if (r.ok) this.#marks = Object.fromEntries(MARKS.flatMap((k) => (r.next[k] === undefined ? [] : [[k, r.next[k]]])));
  }

  /** A clock that jumps moves every time on the screens, so the autopilot waits until somebody looked. */
  #clockSet(): void {
    if (!this.d.steady) return;
    const apart = this.#now() - this.d.steady();
    const jumped = this.#apart !== null && Math.abs(apart - this.#apart) > JUMP_MS;
    this.#apart = apart;
    if (!jumped || !this.base().autopilot) return;
    this.#jumped = true;
    this.#mark({ pause: true });
    this.#tell();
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
    const before = this.#marking.get(change);
    this.#marking.delete(change);
    if (how === 'refused' && before !== undefined && this.#marking.size === 0) this.#marks = before;
    // The disk has the marks of every press so far, as each save takes them all along.
    if (how === 'saved' && this.#marking.size === 0) this.#marks = null;
    if (how === 'notSaved') for (const id of this.#waiting.get(change) ?? []) this.#unsaved.add(id);
    this.#waiting.delete(change);
    this.#tell();
  }

  /** The request of a change is over, whatever way it went. One that nobody settled was refused before its turn. */
  left(change: object): void {
    if (this.#waiting.has(change) || this.#marking.has(change)) this.settled(change, 'refused');
  }

  show(body: Record<string, unknown>): Pressed {
    const f = crowdFeature(String(body.id));
    if (!f?.show) return no('OpenArena does not know that feature.', 400);
    const target = this.#target(body.fieldId);
    if (target === undefined) return no('Choose a field of this event.', 400);
    const now = this.#now();
    const bare = this.#bare();
    const under = this.#order(bare, target);
    // SHOW ANYWAY is only for a screen that a loaded match, or one to be played again, has now.
    const anyway = body.anyway === true && this.#anyway(target, under);
    const why = this.#cannot(f.id, bare) ?? this.#late(body.seq) ?? this.#locked(target, under, anyway) ?? (anyway ? null : this.#long(f.id, this.#wait(target, bare)));
    if (why) return no(why);
    const card = f.id === 'thanks' ? this.#nextCard() : undefined;
    const item: CrowdItem = {
      id: f.id,
      n: (this.#n = Math.max(this.#n + 1, now)),
      starts: this.#starts(),
      from: now,
      until: now + (this.#lengthSec(f.id) === null ? ASK_MS + ANSWER_MS : this.#lengthSec(f.id)! * 1000),
      ...(anyway ? { any: true as const } : {}),
      ...(target === null ? {} : { fieldId: target }),
      ...(card === undefined ? {} : { card }),
    };
    this.#set(item);
    return { ok: true, item };
  }

  /** YES, KEEP IT: an item with no length of its own stays for another 3 minutes. */
  keep(body: Record<string, unknown>): Pressed {
    const { item } = this.live();
    if (!item || item.n !== body.n || (!item.pin && crowdFeature(item.id)!.lengthSec !== null)) return no('IT IS GONE ALREADY');
    this.#set({ ...item, until: this.#now() + ASK_MS + ANSWER_MS });
    return { ok: true, item: this.#item };
  }

  showMatch(body: Record<string, unknown>): Pressed {
    const r = this.d.state().matches.byKey[String(body.matchKey)];
    if (r?.state === 'running') return no(`${shortName(r.match)} STARTED. IT HAS THE SCREEN`);
    if (r?.state !== 'loaded') return no('THAT MATCH IS NOT LOADED NOW');
    this.#match = r.match.matchKey;
    const ends = this.marks().ceremony !== null;
    if (ends) this.#mark({ ceremony: false });
    this.#set(null);
    return ends ? { ok: true, save: true } : { ok: true };
  }

  /** SKIP: the item goes, or the one that would come next waits for another turn. */
  skip(): Pressed {
    if (this.#chosen().item) this.#set(null);
    else if (!this.auto.skip()) return no('NOTHING TO SKIP');
    return { ok: true };
  }

  /** PIN: what is there stays, until the desk is asked. Up next stays until the day is over. */
  pin(): Pressed {
    const now = this.#now();
    const shown = this.d.shown(this.live());
    const { kind, item, auto } = this.#order(shown, null);
    const id = kind === 'item' ? item!.id : kind === 'break' ? 'breakClock' : kind === 'turns' ? auto?.base : undefined;
    if (!id || !crowdFeature(id)?.show || this.#cannot(id as CrowdId, shown)) return no('NOTHING TO PIN');
    this.#set({ from: now, starts: this.#starts(), ...item, id: id as CrowdId, n: (this.#n = Math.max(this.#n + 1, now)), until: id === 'upNext' ? this.#today().to : now + ASK_MS + ANSWER_MS, pin: true });
    return { ok: true, item: this.#item };
  }

  unpin(): Pressed {
    if (this.#item?.pin) this.#set(null);
    return { ok: true };
  }

  /** A card that goes off leaves the screens at once. */
  cardOff(id: string): void {
    if (this.#item?.card === id) this.#set(null);
    this.auto.cardOff(id);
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
    this.auto.normal();
    return { ok: true };
  }

  /** FIND A SCREEN: each screen says its name for a moment. */
  find(): Pressed {
    this.#findUntil = this.#now() + FIND_MS;
    this.#tell();
    return { ok: true };
  }

  /** What one screen gets with its beat while they are looked for. */
  finding(seen: ScreenSeen): { find?: { name: string; until: number }; group?: string } {
    const lobby = seen.kind === 'pit' && seen.id && this.screen(seen.id)?.group === 'lobby' ? { group: 'lobby' } : {};
    if (this.#now() >= this.#findUntil || !this.#isBig(seen)) return lobby;
    const { label } = this.#named().find((s) => s.of === seen)!;
    return { ...lobby, find: { name: label, until: this.#findUntil } };
  }

  #isBig = (s: ScreenSeen): boolean => s.kind === 'display' || s.kind === 'pit';

  /** The big screens by their names. Those without one are numbered when there are more, each device once. */
  #named(): Array<ScreenSeen & { label: string; of: ScreenSeen }> {
    const all = this.d.screens().filter(this.#isBig);
    const bare = (kind: string) => [...new Set(all.filter((s) => s.kind === kind && !s.name && !(s.id && this.screen(s.id))).map((s) => s.id ?? s))];
    return all.map((s) => {
      const saved = s.id ? this.screen(s.id) : null;
      const name = saved?.name ?? s.name;
      const others = bare(s.kind);
      const label = name?.toUpperCase() ?? `${s.kind === 'display' ? 'MAIN' : 'PIT'} SCREEN${others.length > 1 ? ` ${others.indexOf(s.id ?? s) + 1}` : ''}`;
      return { ...s, ...saved, label, of: s };
    });
  }

  /** What the strip of every desk page says. */
  strip(state = this.d.shown(this.live())): CrowdStrip {
    const now = this.#now();
    const { matches, hold } = this.d.state();
    const o = (screenOrder as Order)(state, now, { fieldId: null });
    const { then, normalUntil, late } = this.auto.says(now);
    const name = (key: string) => (matches.byKey[key] ? shortName(matches.byKey[key]!.match) : '');
    const wait = this.#wait(null, state);
    const next = (publicTimes as Times)(state, now, null)[0];
    const { paused, held, ceremony } = this.marks();
    return {
      now,
      autopilot: this.base().autopilot === true,
      failed: this.auto.failed,
      clock: this.#jumped && paused !== null,
      busy: Object.values(matches.byKey).some((r) => PLAYING.has(r.state) && !(r.state === 'committed' && isPracticeMatch(r.match))),
      on: { kind: o.kind, id: o.item?.id ?? null, base: o.auto?.base ?? null, match: o.record ? shortName(o.record.match) : null, until: o.item?.until ?? null },
      then,
      paused,
      held,
      hold: Boolean(hold),
      ceremony,
      normalUntil,
      waits: wait ? { matchKey: wait.record.match.matchKey, name: shortName(wait.record.match), sec: wait.takesMs === null ? null : Math.max(0, Math.round(wait.takesMs / 1000)) } : null,
      next: next?.atMs == null ? null : { name: shortName(next.record.match), at: next.atMs },
      late: late && !hold && ceremony === null && !this.d.state().alerts.statusCard ? { name: name(late.key), min: late.min } : null,
    };
  }

  /** What the CROWD page shows. */
  view(): CrowdNow {
    const live = this.live();
    const now = this.#now();
    // The public state is much work for the core: once as it is, and once without the item.
    const bare = this.#bare(live);
    const state = live.item ? this.d.shown(live) : bare;
    const { matches, event, alerts, meta } = this.d.state();
    const fields = event.settings?.fields ?? [];
    const mains = this.d.screens().filter((s) => s.kind === 'display');
    const asked = fields.map((f) => f.fieldId).filter((f) => mains.some((s) => s.field === f));
    const shared = asked.length === 0 || mains.some((s) => s.field === null);
    const named = (r: MatchRecord) => ({ matchKey: r.match.matchKey, name: shortName(r.match), fieldId: r.match.fieldId });
    return {
      now,
      strip: this.strip(state),
      seq: meta.lastSeq,
      emergency: alerts.emergency !== null,
      linked: this.#linked(),
      hold: Boolean(this.d.state().hold),
      live,
      settings: this.settings(),
      fields: fields.map((f) => ({ fieldId: f.fieldId, label: f.label })),
      break: this.d.plannedBreak(),
      ready: Object.fromEntries(CROWD_FEATURES.filter((f) => f.show).map((f) => [f.id, { sec: this.#lengthSec(f.id), why: this.#cannot(f.id, bare) }])),
      running: Object.values(matches.byKey).filter((r) => r.state === 'running').map(named),
      loaded: Object.values(matches.byKey).filter((r) => r.state === 'loaded' && matches.onField[r.match.fieldId] === r.match.matchKey).map((r) => ({ ...named(r), since: Date.parse(r.since ?? '') || null })),
      seen: this.#named().map(({ of: _of, ...s }) => s),
      screens: [...(shared ? [null] : []), ...asked].map((fieldId): CrowdScreenNow => {
        const under = this.#order(bare, fieldId);
        const o = state === bare ? under : this.#order(state, fieldId);
        const wait = this.#wait(fieldId, bare);
        const next = (publicTimes as Times)(state, now, fieldId)[0];
        return {
          fieldId,
          kind: o.kind,
          base: o.base,
          auto: o.auto?.base ?? null,
          item: o.item,
          match: o.record ? named(o.record) : null,
          locked: this.#locked(fieldId, under, false),
          anyway: this.#anyway(fieldId, under),
          takes: wait ? { name: shortName(wait.record.match), sec: wait.takesMs === null ? null : Math.max(0, Math.round(wait.takesMs / 1000)) } : null,
          long: CROWD_FEATURES.filter((f) => f.show && this.#long(f.id, wait) !== null).map((f) => f.id),
          freeSec: wait ? (wait.takesMs === null ? null : Math.max(0, Math.round(wait.takesMs / 1000))) : next?.atMs == null ? null : Math.max(0, Math.round((next.atMs - now) / 1000)),
        };
      }),
    };
  }

  #starts = (): number => newestStart(this.d.state().matches);
  #now = (): number => this.d.now().getTime();
  #linked = (): boolean => this.d.state().mode.fieldMode === 'linked';
  #cards = () => thanksCards(this.settings(), this.d.state().teams.order.length);

  #nextCard(): string | undefined {
    const cards = this.#cards();
    this.#card = (this.#card + 1) % Math.max(1, cards.length);
    return cards[this.#card]?.id;
  }

  #lengthSec(id: CrowdId): number | null {
    return id === 'rankings' ? rankPassSec(this.d.state().rankings.standings?.rows.length ?? 0) : crowdFeature(id)!.lengthSec;
  }

  #target(v: unknown): string | null | undefined {
    if (v === undefined || v === null) return null;
    return this.d.state().event.settings?.fields.some((f) => f.fieldId === v) ? String(v) : undefined;
  }

  /** Why a feature has nothing to show, or null. */
  #cannot(id: CrowdId, shown?: object): string | null {
    if (!crowdOn(this.settings(), id)) return 'TURN IT ON FIRST';
    if (id === 'rankings' && !this.d.state().rankings.standings?.rows.length) return 'NO RANKINGS YET';
    if (id === 'thanks' && this.#cards().length === 0) return 'EVERY CARD IS OFF';
    if (id === 'breakClock' && !this.d.plannedBreak()) return 'NO BREAK IS ON';
    if (id === 'bestOfDay' && !bestIsToday(((shown ?? this.#bare()) as { screens: { crowd: { best?: BestOfDay | null } } }).screens.crowd.best, this.#now())) return `AFTER ${BEST_FROM_MATCHES} MATCHES`;
    return null;
  }

  /** A press made before a match started or a message went up, which came in after it. */
  #late(seq: unknown): string | null {
    if (typeof seq !== 'number') return 'Reload this page and try again.';
    const events = this.d.recent();
    for (let i = events.length - 1; i >= 0 && events[i]!.seq > seq; i -= 1) {
      const ev = events[i]!;
      const r = this.d.state().matches.byKey[(ev.data as { matchKey?: string }).matchKey ?? ''];
      if (ev.type === 'match.started') return `NOT SHOWN, ${r ? shortName(r.match) : 'A MATCH'} STARTED`;
      if (ev.type === 'emergency.raised') return 'NOT SHOWN, AN EMERGENCY MESSAGE WENT UP';
    }
    return null;
  }

  /** The screens as they are without an item, so a second one may take the place of the first. */
  #bare = (live = this.live()): object => this.d.shown({ ...live, item: null });
  #order = (state: object, fieldId: string | null): Shown => (screenOrder as Order)(state, this.#now(), { fieldId });

  /** The loaded match that takes the screen first. */
  #wait = (fieldId: string | null, state: object) => (waitingLoaded as Waiting)(state, this.#now(), fieldId).sort((a, b) => (a.takesMs ?? Infinity) - (b.takesMs ?? Infinity))[0];

  /** Why it does not fit before a loaded match takes the screen, or null. Nothing is cut short to fit. */
  #long(id: CrowdId, wait: ReturnType<Waiting>[number] | undefined): string | null {
    const sec = this.#lengthSec(id);
    if (sec === null || !wait || wait.takesMs === null || sec * 1000 <= wait.takesMs) return null;
    return `TOO LONG: ${shortName(wait.record.match)} TAKES THE SCREEN FIRST`;
  }

  /** Whether SHOW ANYWAY may cover what has the screen now. */
  #anyway(fieldId: string | null, under: Shown): boolean {
    return ['loaded', 'again'].includes(under.kind) && this.#locked(fieldId, under, true) === null;
  }

  /** What has the screen that no item may cover, or null. `o`: the screen without an item. */
  #locked(fieldId: string | null, o: Shown, anyway: boolean): string | null {
    if (this.d.state().alerts.emergency) return 'LOCKED: EMERGENCY MESSAGE';
    if (this.#linked()) return 'LOCKED: THE OFFICIAL SYSTEM HAS THE SCREEN';
    const name = o.record ? shortName(o.record.match) : '';
    if (o.kind === 'match') {
      const running = Object.values(this.d.state().matches.byKey).filter((r) => r.state === 'running' && (!fieldId || r.match.fieldId === fieldId));
      return running.length > 1 ? `LOCKED: ${running.length} MATCHES RUNNING` : `LOCKED: ${name} HAS THE SCREEN`;
    }
    if (o.kind === 'result' && !o.base) return `LOCKED: RESULT OF ${name}`;
    if (o.kind === 'selection') return 'LOCKED: ALLIANCE SELECTION';
    if (o.kind === 'ceremony') return 'LOCKED: CEREMONY';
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
