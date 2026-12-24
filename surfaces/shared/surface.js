// @ts-check
/**
 * The frame every display surface runs in: the live feed, the core's clock,
 * the season's timing, the last live scores, the emergency plate, and a
 * steady tick for clocks. A surface supplies one `render(ctx)`; this calls it
 * whenever state changes and four times a second while a clock may move.
 */

import { SAYS, connect, fetchSeason, measureClockOffset, restartOnError, showEmergency, showStandby } from './client.js';
import { applyEventTheme, eventThemeOf, toEventTheme } from './event-theme.js';
import { showReconnecting } from './model.js';

/**
 * @typedef {import('./model.js').PublicState} PublicState
 * @typedef {import('./model.js').LiveScores} LiveScores
 * @typedef {import('./model.js').SideLabel} SideLabel
 * @typedef {{
 *   pack: { packId: string, gameName: string, fictional: boolean, periods: import('./clock.js').Period[], clockAxis: import('./clock.js').ClockAxis, stations: string[], scoringFields?: Array<Record<string, unknown>> } | null,
 *   profile: { programId: string, displayName: string, sides: SideLabel[] } | null,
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
 * }} SurfaceContext
 */

/** How often a screen draws, at the least. */
const TICK_MS = 250;
/** This device's clock moved by more than this since the core's time was measured: it is measured again. */
const CLOCK_SLIP_MS = 250;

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
 * Starts a surface.
 * @param {{
 *   render: (ctx: SurfaceContext) => void,
 *   tick?: (ctx: SurfaceContext) => void,
 *   emergency?: HTMLElement,
 *   standby?: HTMLElement,
 *   reconnectStrip?: HTMLElement,
 * }} options
 * @returns {ReturnType<typeof connect>} The link, so a screen can tell the core about itself.
 */
export function startSurface(options) {
  restartOnError();
  const params = new URLSearchParams(location.search);
  applyDisplayParams(params);
  let offset = 0;
  /** True once the core's clock was measured; until then its hello sets the time. */
  let measured = false;
  /** This device's wall clock minus its steady clock when that was. They part when the computer sets its clock. */
  let apart = 0;
  let measuring = false;
  /** Counts links, so a clock answer that sat on a dead one is dropped. */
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
  let lostAt = 0;

  const now = () => Date.now() + offset;

  /** @returns {SurfaceContext | null} */
  const ctx = () =>
    state
      ? { state, season, live, posted, stopped, now, status, lostForMs: status === 'live' ? 0 : Date.now() - lostAt, params }
      : null;

  /** The one writer of the Reconnecting band, on every screen: only after the feed has been down past the threshold. */
  const syncReconnect = () => {
    const strip = options.reconnectStrip;
    if (!strip) return;
    const c = ctx();
    strip.classList.toggle('fs-hidden', !c || !showReconnecting(c));
    if (strip.textContent !== SAYS.reconnectingScores.what) strip.textContent = SAYS.reconnectingScores.what;
  };

  const draw = () => {
    const c = ctx();
    if (!c) return;
    // The safety plate first, before anything below can throw.
    if (options.emergency) showEmergency(options.emergency, c.state.alerts.emergency);
    applyEventTheme(eventThemeOf(c.state.display, c.params), toEventTheme(c.state.display?.theme));
    options.render(c);
  };

  /** Asks the core for its time. False once a newer link asked. @param {number} mine */
  const measure = async (mine) => {
    const was = Date.now() - performance.now();
    try {
      const o = await measureClockOffset();
      if (mine !== links) return false;
      offset = o;
      apart = was;
      measured = true;
    } catch {
      // Keep the last offset.
    }
    return true;
  };

  /** A computer that sets its clock during the day would show a wrong match clock until the next link. */
  const watchClock = () => {
    if (!measured || measuring || status !== 'live' || Math.abs(Date.now() - performance.now() - apart) < CLOCK_SLIP_MS) return;
    measuring = true;
    void measure(links).finally(() => (measuring = false));
  };

  const sync = async () => {
    const mine = ++links;
    if (!(await measure(mine))) return;
    try {
      season = await fetchSeason();
    } catch {
      // Keep the last season; clocks count up without one.
    }
    draw();
  };

  const link = connect({
    onClock: (o) => {
      if (!measured) offset = o;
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
      state = s;
      draw();
      // The event changed its own lengths or points: read the season again, so the clock counts the new ones.
      if (rules) fetchSeason().then((v) => { season = v; draw(); }, () => undefined);
    },
    onEvent: (ev) => {
      if (ev.type === 'score.realtime') {
        const data = /** @type {{ matchKey: string, sides: Array<{ id: string, score: number }> }} */ (/** @type {unknown} */ (ev.data));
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
    onStatus: (s, silentMs = 0) => {
      // A link that went silent was lost when it was last heard, not when the page noticed.
      if (s !== 'live' && status === 'live') lostAt = Date.now() - silentMs;
      if (s === 'connecting') lostAt = Date.now();
      status = s;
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
      const start = record?.state === 'running' ? Date.parse(record.startedAt ?? '') : NaN;
      if (Number.isFinite(start)) ms = Math.min(ms, 1000 - ((((now() - start) % 1000) + 1000) % 1000) + 5);
    }
    return ms;
  };
  const beat = () => {
    // Planned first, so a tick that throws never stops the clock.
    setTimeout(beat, untilTick());
    watchClock();
    syncReconnect();
    const c = ctx();
    if (c && options.tick) options.tick(c);
  };
  setTimeout(beat, TICK_MS);
  return link;
}
