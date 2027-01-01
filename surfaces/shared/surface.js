// @ts-check
/**
 * The frame every display surface runs in: the live feed, the core's clock,
 * the season's timing, the last live scores, the emergency plate, and a
 * steady tick for clocks. A surface supplies one `render(ctx)`; this calls it
 * whenever state changes and four times a second while a clock may move.
 */

import { OLD_BEAT_MS, behind, isLate, missedEmergency } from './beat.js';
import { SAYS, connect, fetchSeason, markSimulation, restartOnError, showEmergency, showStandby } from './client.js';
import { startMs } from './clock.js';
import { coreClock } from './core-clock.js';
import { withCrowd, withoutItem } from './crowd.js';
import { applyEventTheme, eventThemeOf, toEventTheme } from './event-theme.js';
import { timeText } from './event-time.js';
import { showReconnecting } from './model.js';

/**
 * @typedef {import('./model.js').PublicState} PublicState
 * @typedef {import('./model.js').LiveScores} LiveScores
 * @typedef {import('./model.js').SideLabel} SideLabel
 * @typedef {{
 *   pack: { packId: string, gameName: string, fictional: boolean, periods: import('./clock.js').Period[], clockAxis: import('./clock.js').ClockAxis, stations: string[], scoringFields?: Array<Record<string, unknown>> } | null,
 *   profile: { programId: string, displayName: string, sides: SideLabel[], cardOn?: 'number' | null } | null,
 * }} Season
 * @typedef {{
 *   state: PublicState,
 *   season: Season,
 *   live: LiveScores,
 *   posted: Record<string, number>,
 *   stopped: Record<string, number>,
 *   now: () => number,
 *   status: 'connecting' | 'live' | 'reconnecting',
 *   lostForMs: number,
 *   params: URLSearchParams,
 *   lobby: () => boolean,
 * }} SurfaceContext
 *   `lobby`: the host put this pit page in the lobby group.
 */

/** How often a screen draws, at the least. */
const TICK_MS = 250;

/** Whether a screen with this state may load again: a reload would blank a running match, or the emergency plate for a moment. @param {import('./model.js').PublicState} state */
export const loadsAgain = (state) => !state.alerts.emergency && !Object.values(state.matches.onField).some((k) => k !== null && state.matches.byKey[k]?.state === 'running');

/** @param {string} id */
export const byId = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

/**
 * Applies the URL settings every surface shares: `reversed=1` swaps the
 * sides, and `motion=none` removes every transition.
 * @param {URLSearchParams} params
 */
export function applyDisplayParams(params) {
  const root = document.documentElement;
  if (params.get('reversed') === '1') root.dataset.reversed = '';
  if (params.get('motion') === 'none') root.dataset.motion = 'none';
}

/**
 * The emergency plate of a page with no match on it (the front page and the test card): the link of
 * `connect`, with the plate drawn from the state, the event, and the beat, as `startSurface` draws it.
 * @param {HTMLElement} el
 * @param {{ onState?: (state: any) => void, onStatus?: (status: 'connecting' | 'live' | 'reconnecting') => void, reconnectStrip?: HTMLElement }} [options]
 *   `onState` also gets a state that only an event or a beat changed.
 */
export function connectPlate(el, options = {}) {
  restartOnError();
  const clock = coreClock();
  /** @type {any} */
  let state = null;
  let differs = '';
  let askedFor = '';
  let status = 'connecting';
  let lostAt = Date.now();
  /** @param {any} next */
  const show = (next) => {
    state = next;
    showEmergency(el, state.alerts?.emergency ?? null);
    options.onState?.(state);
  };
  const strip = options.reconnectStrip;
  const syncReconnect = () => {
    if (strip) strip.classList.toggle('fs-hidden', !state || !showReconnecting({ status, lostForMs: Date.now() - lostAt }));
  };
  const link = connect({
    onClock: clock.hello,
    onState: show,
    onUrgent: (change) => {
      if (state) show(change(state));
      else showEmergency(el, change({}).alerts?.emergency ?? null);
    },
    onBeat: (beat) => {
      if (beat.n !== undefined && isLate(beat, clock.now())) return;
      if (!state) {
        if (beat.emergency) showEmergency(el, beat.emergency);
        return;
      }
      const missed = missedEmergency(state, beat);
      if (missed) show({ ...state, alerts: { ...state.alerts, emergency: missed } });
      const was = differs;
      differs = missed ? was : behind(state, beat);
      if ((missed || (differs && differs === was)) && askedFor !== JSON.stringify([beat.emergency, beat.fields])) {
        askedFor = JSON.stringify([beat.emergency, beat.fields]);
        link.reload();
      }
    },
    onRead: syncReconnect,
    onStatus: (s, silentMs = 0) => {
      if (s !== 'live' && status === 'live') lostAt = Date.now() - silentMs;
      status = s;
      options.onStatus?.(s);
      syncReconnect();
    },
  });
  if (strip) {
    strip.textContent = SAYS.reconnecting.what;
    setInterval(syncReconnect, TICK_MS);
  }
  return link;
}

/**
 * Starts a surface.
 * @param {{
 *   render: (ctx: SurfaceContext) => void,
 *   tick?: (ctx: SurfaceContext) => void,
 *   emergency?: HTMLElement,
 *   standby?: HTMLElement,
 *   reconnectStrip?: HTMLElement,
 *   lastUpdated?: (ctx: SurfaceContext) => boolean,
 *   named?: () => boolean,
 * }} options `lastUpdated`: whether the band says how old the page is, for a page with no match on it.
 * `named`: whether what is up now leaves room for the name of the screen. Without it the screen never shows one.
 * @returns {ReturnType<typeof connect>} The link, so a screen can tell the core about itself.
 */
export function startSurface(options) {
  restartOnError();
  const params = new URLSearchParams(location.search);
  applyDisplayParams(params);
  const clock = coreClock();
  /** Counts links, so the start of an older one ends there. */
  let links = 0;
  /** @type {PublicState | null} */
  let state = null;
  /** @type {Season} */
  let season = { pack: null, profile: null };
  /** @type {LiveScores} */
  const live = {};
  /** @type {Record<string, number>} When each match was posted, in core ms (the core saves it), so a screen can hold its final score, even after a reload. */
  const posted = {};
  /**
   * @type {Record<string, number>} When each match was stopped, in core ms, from the public match.aborted event,
   * so a stopped clock shows the time left (clockView's stoppedAt). A screen that joined after the stop has it from the match's own `stopped`, or none.
   */
  const stopped = {};
  /** @type {'connecting' | 'live' | 'reconnecting'} */
  let status = 'connecting';
  let lostAt = Date.now();
  /** When a state was last read with no link. 0: not since the link was lost. */
  let readAt = 0;
  /** When a beat that was not late last came, on this device's steady clock. Null until the first of this link, and with a core that numbers none. @type {number | null} */
  let goodBeat = null;
  /** What the last beat had that this screen did not, and what the state was last loaded again for. */
  let differs = '';
  let askedFor = '';
  /** What the desk chose for the screens, from the last beat of this link. It is newer than any state on its way. @type {import('./model.js').CrowdLive | null} */
  let chosen = null;

  const { now } = clock;

  const nameTag = options.named ? document.createElement('div') : null;
  let nameUntil = 0;
  let inLobby = false;
  /** FIND A SCREEN: the name of this screen at its foot for a moment, never over a match, its result, or an emergency. */
  const syncName = () => {
    nameTag?.classList.toggle('fs-hidden', !state || Boolean(state.alerts.emergency) || !options.named?.() || now() >= nameUntil);
  };
  if (nameTag) {
    nameTag.className = 'fs-name fs-hidden';
    document.body.append(nameTag);
  }

  /** How long the last good beat is ago, once that is too long; else 0. */
  const beatLostMs = () => {
    const ago = goodBeat === null ? 0 : performance.now() - goodBeat;
    return ago > OLD_BEAT_MS ? ago : 0;
  };

  /** @returns {SurfaceContext | null} */
  const ctx = () => {
    if (!state) return null;
    const late = status === 'live' ? beatLostMs() : 0;
    const lostForMs = status === 'live' ? late : Date.now() - lostAt;
    return { state: lostForMs > OLD_BEAT_MS ? withoutItem(state) : state, season, live, posted, stopped, now, status: late ? 'reconnecting' : status, lostForMs, params, lobby: () => inLobby };
  };

  /** The one writer of the Reconnecting band, on every screen: only after the feed has been down past the threshold. */
  const syncReconnect = () => {
    const strip = options.reconnectStrip;
    if (!strip) return;
    const c = ctx();
    strip.classList.toggle('fs-hidden', !c || !showReconnecting(c));
    const words = c && options.lastUpdated?.(c) ? `LAST UPDATED ${timeText(now() - (readAt ? Date.now() - readAt : c.lostForMs))}` : SAYS.reconnectingScores.what;
    if (strip.textContent !== words) strip.textContent = words;
  };

  const draw = () => {
    const c = ctx();
    if (!c) return;
    // The safety plate first, before anything below can throw.
    if (options.emergency) showEmergency(options.emergency, c.state.alerts.emergency);
    markSimulation(c.state, true);
    applyEventTheme(eventThemeOf(c.state.display, c.params), toEventTheme(c.state.display?.theme));
    // How this program marks a carried yellow card (board.js, teamNumber).
    document.documentElement.dataset.cardOn = c.season.profile?.cardOn ?? '';
    options.render(c);
    syncName();
  };

  const sync = async () => {
    const mine = ++links;
    await clock.measure();
    if (mine !== links) return;
    try {
      season = await fetchSeason();
    } catch {
      // Keep the last season; clocks count up without one.
    }
    draw();
  };

  /** An update left this page with old code. It loads again between matches, never over a plate. */
  let updated = false;
  const link = connect({
    onUpdated: () => (updated = true),
    followsMatch: true,
    onClock: clock.hello,
    onBeat: (beat) => {
      if (beat.n !== undefined) {
        if (isLate(beat, now())) return;
        goodBeat = performance.now();
      }
      // Before the first state there is no page yet, but the plate needs none.
      if (!state && beat.emergency && options.emergency) showEmergency(options.emergency, beat.emergency);
      const missed = state && missedEmergency(state, beat);
      if (state && missed) {
        state = { ...state, alerts: { ...state.alerts, emergency: missed } };
        draw();
      }
      // The state that has a change comes a moment after its message, so only a difference that stays is loaded again, once.
      const was = differs;
      differs = missed ? was : state ? behind(state, beat) : '';
      if ((missed || (differs && differs === was)) && askedFor !== JSON.stringify([beat.emergency, beat.fields])) {
        askedFor = JSON.stringify([beat.emergency, beat.fields]);
        link.reload();
      }
      // A planned break begins and ends with no event, so the core says it with each beat.
      if (beat.break !== undefined && state?.screens) state = { ...state, screens: { ...state.screens, break: beat.break } };
      if (beat.fun !== undefined && state?.screens) state = { ...state, screens: { ...state.screens, fun: beat.fun } };
      nameUntil = beat.find?.until ?? 0;
      inLobby = beat.group === 'lobby';
      if (nameTag && beat.find) nameTag.textContent = beat.find.name;
      syncName();
      if (beat.crowd) {
        const other = JSON.stringify(chosen) !== JSON.stringify(beat.crowd);
        chosen = beat.crowd;
        if (state) state = withCrowd(state, chosen);
        if (other) draw();
      }
    },
    onState: (s) => {
      // A screen opened or reloaded mid-match shows the live score at once.
      if (s.live && typeof s.live === 'object') {
        // A committed match held under review keeps its last live score there until the desk posts it.
        // A stopped match keeps the last one this screen saw: the core drops it at the stop.
        for (const k of Object.keys(live)) if (s.matches?.byKey?.[k]?.state !== 'aborted') delete live[k];
        Object.assign(live, s.live);
      }
      for (const [k, r] of Object.entries(s.matches?.byKey ?? {})) {
        const at = r.state === 'posted' ? Date.parse(r.postedAt ?? '') : NaN;
        if (Number.isFinite(at)) posted[k] = at;
        // A core that keeps the time of the stop tells a screen that joined after it.
        const stop = r.state === 'aborted' ? Date.parse(r.stopped?.at ?? '') : NaN;
        if (Number.isFinite(stop)) stopped[k] = stop;
      }
      const rules = state && s.event?.rulesSeq !== state.event?.rulesSeq;
      state = withCrowd(s, chosen);
      draw();
      // The event changed its own lengths or points: read the season again, so the clock counts the new ones.
      if (rules) fetchSeason().then((v) => { season = v; draw(); }, () => undefined);
    },
    onEvent: (ev) => {
      if (ev.type === 'score.realtime') {
        const data = /** @type {{ matchKey: string, sides: LiveScores[string] }} */ (/** @type {unknown} */ (ev.data));
        live[data.matchKey] = data.sides;
        draw();
        return;
      }
      const k = typeof ev.data?.matchKey === 'string' ? ev.data.matchKey : null;
      if (!k) return;
      if (ev.type === 'match.posted') {
        const at = Date.parse(ev.at ?? '');
        posted[k] = Number.isFinite(at) ? at : now();
      } else if (ev.type === 'match.aborted') {
        const at = Date.parse(ev.at ?? '');
        stopped[k] = Number.isFinite(at) ? at : now();
      } else if (ev.type === 'match.loaded') {
        // A replay never shows the last attempt's live score, final, or stop.
        delete live[k];
        delete posted[k];
        delete stopped[k];
      } else if (ev.type === 'match.started') {
        delete live[k];
        delete stopped[k];
      }
    },
    onUrgent: (change) => {
      if (state) {
        state = change(state);
        draw();
      } else if (options.emergency) showEmergency(options.emergency, change({}).alerts?.emergency ?? null);
    },
    onRead: () => {
      const first = !readAt;
      readAt = Date.now();
      if (first || !season.pack) void sync();
      syncReconnect();
    },
    onStatus: (s, silentMs = 0) => {
      // A link that went silent was lost when it was last heard, not when the page noticed.
      if (s !== 'live' && status === 'live') lostAt = Date.now() - silentMs;
      if (s === 'live') readAt = 0;
      status = s;
      goodBeat = null;
      chosen = null;
      if (s === 'live') void sync();
      syncReconnect();
      if (!state && options.standby) showStandby(options.standby, SAYS.connecting);
      draw();
    },
  });

  /** Until the next draw: a quarter second, or less when a running match turns to its next second before that, so two screens side by side turn together. */
  const untilTick = () => {
    let ms = TICK_MS;
    for (const key of Object.values(state?.matches?.onField ?? {})) {
      const record = key ? state?.matches.byKey[key] : undefined;
      const start = record?.state === 'running' ? startMs(record.startedAt) : NaN;
      if (Number.isFinite(start)) ms = Math.min(ms, 1000 - ((((now() - start) % 1000) + 1000) % 1000) + 5);
    }
    return ms;
  };
  const beat = () => {
    // Planned first, so a tick that throws never stops the clock.
    setTimeout(beat, untilTick());
    if (status === 'live') clock.watch();
    if (updated && status === 'live' && state && loadsAgain(state)) return location.reload();
    syncReconnect();
    syncName();
    const c = ctx();
    if (c && options.tick) options.tick(c);
  };
  setTimeout(beat, TICK_MS);
  return link;
}
