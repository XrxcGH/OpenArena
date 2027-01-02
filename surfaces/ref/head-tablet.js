// @ts-check
/**
 * The head referee tablet: both alliances with their fouls and cards while
 * the match runs, the crew's answers after it, SUBMIT TO DESK, the places and
 * how often they rotate. STOP MATCH stands in the bar while a match runs, asks
 * nothing, and answers even while the page ignores other taps.
 */

import { get, post } from '../shared/act.js';
import { DISK_NOTE, ask, band, bar, btn, cardMark, clockOf, draftRule, enterBtn, foot, foulBox, foulRow, h, icon, inAuto, kindWord, live, locked, mountStage, named, newPress, note, numberBox, other, plate, repeats, scrollList, sends, some, stays, teams, toast, tone, typed, waits, whys } from '../shared/crew-parts.js';
import { tabletLive, tabletNow, tabletState } from '../shared/tablet.js';
import { sawValues } from './review-words.js';
import { load, save } from '../score/entry.js';
import { answerOf, callId, unsent, withCalls, withCards } from './calls.js';

const LOST_MS = 20_000;

/** Whether cards go to the whole alliance in this match. @param {any} m */
export const wholeAlliance = (m) => m.level === 'playoff' || m.level === 'final';

/** @param {any} m CrewMatchView @param {any} s one of its sides */
export const sideName = (m, s) => (s.alliance !== null && wholeAlliance(m) ? `ALLIANCE ${s.alliance}` : s.id.toUpperCase());

/** Every team of the alliance: the ones that play, then those that sit out. They all carry its cards. @param {any} s @returns {string[]} */
export const membersOf = (s) => [...s.teams, ...(s.sitsOut ?? [])];

/**
 * What a card would do, before it is given. The core decides again.
 * @param {any} m @param {string} sideId @param {string | null} team @param {'warning' | 'yellow' | 'red'} card @param {any[]} cards the cards of this match
 * @param {string} [not] a card that this one replaces
 */
export function cardEffect(m, sideId, team, card, cards, not) {
  const s = m.sides.find((/** @type {any} */ x) => x.id === sideId);
  const all = wholeAlliance(m);
  const who = all ? sideName(m, s) : (team ?? '');
  const had = card === 'yellow' && ((all ? s.allianceYellow : s.yellow.includes(team)) || cards.some((c) => c.cardId !== not && c.side === sideId && (all || c.team === team) && c.given === 'yellow'));
  const red = card === 'red' || had;
  const head = red ? (all ? `${who} LOSES THIS MATCH` : had ? 'SECOND YELLOW IS RED' : 'RED CARD') : card === 'yellow' ? 'YELLOW CARD' : s.warned.includes(team) ? 'ANOTHER WARNING' : 'FIRST TIME: A WARNING';
  const says = red
    ? all ? `All ${membersOf(s).length > 3 ? membersOf(s).length : ''} teams get the card. Score shown: 0.`.replace('  ', ' ') : `${who} is out of ${m.short}: 0 ranking points.`
    : card === 'yellow' ? `${who} keeps it. The next yellow is red.` : s.warned.includes(team) ? `${who} had a warning at this event already.` : `${who} has no warning yet at this event.`;
  return { second: had, red, head, says, who, button: `GIVE ${who} A ${red ? 'RED CARD' : card === 'yellow' ? 'YELLOW CARD' : 'WARNING'}` };
}

/**
 * The crew and the scorers as the review shows them: who is ready, and who the match waits for.
 * @param {any} crew HeadRefereeView @param {any} rv the answer of GET /api/review
 * @returns {Array<{ id: string, label: string, state: 'up' | 'talk' | 'wo' | 'dn' | 'wt' | 'nl', says: string, scorer: boolean, go: boolean, sec: number, until: string | null }>}
 */
export function peopleOf(crew, rv) {
  const only = crew.foulRecord === 'countOnly';
  const refs = crew.people.map((/** @type {any} */ p) => {
    const lost = p.link !== 'here' && p.vote === 'waiting';
    const state = p.vote === 'ready' ? 'up' : p.vote === 'talked' ? 'talk' : p.vote === 'without' ? 'wo' : p.vote === 'talk' ? 'dn' : lost ? 'nl' : 'wt';
    const count = only ? '' : some(p.fouls, 'foul');
    const more = { up: '', talk: 'talked', wo: 'went without', dn: 'wants to talk', wt: '', nl: p.heardUntil ? `no link since ${p.heardUntil}` : 'no link' }[state];
    return { id: p.placeId, label: p.label, state, says: [count, more].filter(Boolean).join(', ') || (state === 'up' ? 'ready' : 'waiting'), scorer: false, go: p.canGoWithout || lost, sec: p.waitingSec, until: p.heardUntil };
  });
  const places = new Set(crew.now.map((/** @type {any} */ p) => p.placeId));
  const scorers = (rv.stations ?? []).filter((/** @type {any} */ s) => !places.has(s.stationId)).map((/** @type {any} */ s) => {
    const done = rv.view.sentFinal.includes(s.stationId);
    const lostHere = s.stationId in (rv.view.lost ?? {});
    const gone = s.lastSeenMsAgo === null || s.lastSeenMsAgo > LOST_MS;
    const state = done ? 'up' : lostHere ? 'wo' : gone ? 'nl' : 'wt';
    return { id: s.stationId, label: s.label ?? s.stationId, state, says: done ? 'Done' : lostHere ? 'went without' : gone ? 'no link' : 'still counting', scorer: true, go: true, sec: 0, until: null };
  });
  const order = { nl: 0, dn: 1, wt: 2, up: 3, talk: 3, wo: 3 };
  const all = [...refs, ...scorers];
  // The order of the places stays; only the tablets to act on come first.
  return /** @type {any} */ (all.map((x, i) => ({ x, i })).sort((a, b) => order[/** @type {'nl'} */ (a.x.state)] - order[/** @type {'nl'} */ (b.x.state)] || a.i - b.i).map(({ x }) => x));
}

/** Which page the head referee sees. @param {any} crew @returns {'match' | 'review' | 'sent' | 'posted' | 'practice' | 'replay' | 'idle'} */
export function headPage(crew) {
  const m = crew?.match;
  if (!m) return 'idle';
  if (m.state === 'loaded' || m.state === 'running') return 'match';
  if (m.state === 'aborted' && !m.stopped?.decided) return 'match';
  if (m.state === 'replayPending' || m.stopped?.decided === 'replay') return 'replay';
  if (m.state === 'posted') return 'posted';
  if (m.level === 'practice') return 'practice';
  if (crew.submit.state === 'submitted') return 'sent';
  return 'review';
}

/** A label without its note in brackets, such as "(0 to 3)". @param {string} label */
const short = (label) => label.replace(/\s*\([^)]*\)$/, '');

/** The words of a value. @param {any} v @param {string} kind */
const valueText = (v, kind) => (kind === 'boolean' ? (v ? 'YES' : 'NO') : kind === 'choice' ? String(v || 'none').toUpperCase() : String(v ?? 0));

const RULE_WORDS = { yellow: 'YELLOW', red: 'RED', warning: 'WARNING' };
const REPLAY = /** @type {const} */ ([['arenaFault', 'ARENA FAULT', 'The field went wrong'], ['notSafe', 'NOT SAFE', 'Damage or injury risk'], ['other', 'OTHER', 'Type it']]);
const SENT_BACK = { card: 'WRONG CARD', score: 'WRONG SCORE', other: '' };

/**
 * @param {HTMLElement} app
 * @param {{ first: any, fieldId: string | null, season: () => any, calls: import('./calls.js').Calls, lost: () => void }} o
 */
export function startHead(app, o) {
  const { calls } = o;
  /** @type {any} The answer of GET /api/review. */
  let rv = o.first;
  /** @type {any} The answer of GET /api/crew, for the places between matches. */
  let crewPage = null;
  let offline = false;
  /** The desk's disk refused the last total of this tablet. */
  let full = false;
  let busy = '';
  /** @type {string | null} The match on this page. It stays until another one is on the field. */
  let shown = o.first.matchKey ?? null;
  /** @type {any} */
  const ui = {
    /** @type {Record<string, string | null>} */
    pick: { red: null, blue: null },
    /** @type {any} */
    box: null,
    below: 0,
    /** What was looked at to its end, by the fouls it showed. */
    seen: '',
    /** @type {{ bad: boolean, text: string } | null} */
    line: null,
    stopping: false,
  };

  const crew = () => rv?.crew ?? null;
  const m = () => crew()?.match ?? null;
  const key = () => m()?.matchKey ?? '';
  const only = () => crew()?.foulRecord === 'countOnly';
  const fouls = () => withCalls(crew()?.fouls ?? [], calls.calls, key());
  const cards = () => withCards(crew()?.cards ?? [], calls.calls, key());
  const side = (/** @type {string} */ id) => m().sides.find((/** @type {any} */ s) => s.id === id);
  const liveFouls = () => fouls().filter((f) => !f.removed);
  const pubOf = () => tabletState()?.matches?.byKey?.[key()];
  // A fun match has no cards.
  const fun = () => Boolean(pubOf()?.match?.fun);
  /** The feed says that the match runs before the next answer does. */
  const begun = () => m().state !== 'loaded' || pubOf()?.state === 'running';
  const startedAt = () => (m().state === 'loaded' && begun() ? pubOf().startedAt : m().startedAt);
  const run = () => (m() ? { startedAt: m().startedAt, state: m().state, stoppedAt: m().stopped?.at ?? null } : null);
  const clock = () => {
    const r = run();
    const p = pubOf();
    return clockOf(o.season(), r && p?.state === 'running' ? { ...r, state: 'running', startedAt: p.startedAt } : r, tabletNow());
  };
  /** The newest score: the feed is faster than the next answer while a match runs. @param {any} s */
  const score = (s) => (m().state === 'running' ? (tabletLive()[key()]?.find((x) => x.id === s.id)?.score ?? s.score) : s.score);
  const redraw = () => page.draw();
  const close = () => {
    ui.box = null;
    redraw();
  };
  /** @param {any} box */
  const open = (box) => {
    ui.box = box;
    redraw();
  };

  // ---- the core

  /** The match on the field now, when it is another one than on this page. */
  const onField = () => {
    const st = tabletState();
    const field = m()?.fieldId ?? o.fieldId ?? Object.keys(st?.matches?.onField ?? {})[0];
    const k = field && st?.matches?.onField?.[field];
    const state = k && st.matches.byKey[k]?.state;
    return k && ['loaded', 'running', 'scoring', 'underReview', 'aborted'].includes(state) ? k : null;
  };
  let asked = 0;
  /** The newest question that has its answer. An answer to an earlier one says how it was before. */
  let had = 0;
  const poll = async () => {
    const from = Date.now();
    const n = (asked += 1);
    const now = onField();
    if (now && now !== shown) shown = now;
    const r = await get(`/api/review${shown ? `?match=${encodeURIComponent(shown)}` : ''}`);
    if (r.status === 401 || (r.status === 403 && !r.code)) return o.lost();
    if (n < had) return;
    had = n;
    offline = r.status === 0 || r.status >= 500;
    if (r.ok) {
      const was = key();
      calls.settle(from);
      rv = r;
      if (key() !== was && taps.length) {
        dropTaps(taps.length);
        ui.line = { bad: true, text: 'The last foul counts did not reach the desk.' };
      }
      hadTotal();
      if (key() !== was) Object.assign(ui, { pick: { red: null, blue: null }, box: ui.box?.kind === 'places' ? ui.box : null, seen: '', stopping: false });
      if (!m() || m().state !== 'running') ui.stopping = false;
      void calls.flush();
      void sendTotals();
      if (!crew() || headPage(crew()) !== 'match') {
        const c = await get('/api/crew');
        if (c.ok) crewPage = c;
        askTwo(await get('/api/agree'));
      } else if (ui.box?.kind === 'agree') ui.box = null;
      // Another device took the job over, or the desk does it now.
      const head = crew()?.head ?? fieldOf()?.head;
      if (head && head.holder !== 'you') return o.lost();
    }
    redraw();
  };
  /** What the event lead said yes to and the head referee did not answer yet. Never during a match, and never over another box. @param {any} r GET /api/agree */
  const askTwo = (r) => {
    if (!r.ok) return;
    const q = r.youAreHead ? r.questions.find((/** @type {any} */ x) => x.yes.eventLead && !x.yes.headReferee) : null;
    if (ui.box?.kind === 'agree' && ui.box.id !== q?.id) ui.box = null;
    if (q && !ui.box) ui.box = { kind: 'agree', id: q.id, q };
  };
  /** Posts, says what went wrong, and asks again. @param {string} what @param {string} path @param {any} body @param {() => void} [done] @param {(r: import('./calls.js').Reply) => boolean} [failed] true: nothing to say */
  const act = async (what, path, body, done, failed) => {
    if (busy) return false;
    busy = what;
    redraw();
    const r = await post(path, body);
    busy = '';
    if (r.ok) {
      ui.line = null;
      done?.();
    } else if (!failed?.(r)) ui.line = { bad: true, text: r.problems?.length ? r.problems.join(' ') : (r.says ?? 'That did not work.') };
    await poll();
    return r.ok;
  };
  /** STOP: no question, no waiting for another answer. With no link it says to call it out, and keeps trying for a moment. */
  const stop = async () => {
    ui.stopping = true;
    page.now();
    const r = await post('/api/match/abort', { matchKey: key() });
    ui.stopping = false;
    if (!r.ok && (r.status === 0 || pubOf()?.state !== 'aborted')) ui.line = { bad: true, text: r.status === 0 ? 'STOP did not reach the desk. Call it out now.' : (r.says ?? 'STOP did not work. Call it out now.') };
    void poll();
    page.now();
  };

  /**
   * A card, or what belongs to one. With the job at the desk the head referee types the PIN for each, and the PIN is
   * never kept in the line of calls.
   * @param {string} go @param {string} path @param {any} body @param {() => void} send without a PIN
   */
  const withPin = (go, path, body, send) => {
    if (crew()?.head?.mode !== 'desk') return send();
    const input = /** @type {HTMLInputElement} */ (h('input', { type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: '12', 'aria-label': 'Head referee PIN' }));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void sendPin();
    });
    open({ kind: 'pin', go, path, body, input, line: '' });
  };
  const sendPin = async () => {
    const b = ui.box;
    if (b?.kind !== 'pin' || busy || !b.input.value) return;
    const pin = b.input.value;
    b.input.value = '';
    // The page draws nothing while somebody types in it.
    b.input.blur();
    await act('pin', b.path, { ...b.body, pin }, () => { if (ui.box === b) ui.box = null; }, (r) => {
      b.line = r.problems?.length ? r.problems.join(' ') : (r.says ?? 'That did not work.');
      return true;
    });
  };

  // ---- calls

  const words = (/** @type {any} */ f) => `${m().short} ${f.side.toUpperCase()} ${f.team ?? 'no team'} ${kindWord(f.kind)}`;
  const ruleOf = (/** @type {string | null} */ code) => (code === null ? null : { code, label: crew().rules.find((/** @type {any} */ r) => r.code === code)?.label ?? '' });
  /** What the clock says for a call made now. */
  const atNow = () => {
    const c = clock();
    const on = m().state === 'running' || (m().state === 'loaded' && begun());
    return { sent: on ? Math.round(c.elapsed * 10) / 10 : null, text: on ? c.text : null, auto: on && inAuto(o.season(), c) };
  };
  /** @param {string} sideId @param {'minor' | 'major'} kind @param {string | null} team @param {string | null} rule */
  const addFoul = (sideId, kind, team, rule) => {
    const t = atNow();
    const f = { side: sideId, kind, team };
    if (only()) calls.add('/api/foul/count', { tap: callId('t'), matchKey: key(), startedAt: startedAt(), side: sideId, kind, by: 1 }, words({ ...f, team: '' }));
    else calls.add('/api/foul/add', { foulId: callId('f'), matchKey: key(), startedAt: startedAt(), ...f, rule, matchClock: t.sent }, words(f), { points: m().points[kind], to: other(sideId), rule: ruleOf(rule), place: 'HEAD', clock: t.text, auto: t.auto });
    ui.pick[sideId] = null;
  };
  /** @param {any} f @param {boolean} removed */
  const remove = (f, removed) => {
    calls.add('/api/foul/remove', { foulId: f.foulId, matchKey: key(), version: f.version, removed }, `${words(f)}, ${removed ? 'removed' : 'put back'}`);
    redraw();
  };
  /** @param {any} f */
  const openFoul = (f) => {
    const known = f?.rule && crew().rules.some((/** @type {any} */ r) => r.code === f.rule.code);
    open({ kind: 'foul', id: f?.foulId ?? null, version: f?.version ?? 0, says: f ? `${f.place}${f.clock ? ` entered it at ${f.clock}` : ''}` : m().short, draft: { side: f?.side ?? '', team: f?.team ?? null, kind: f?.kind ?? '', rule: known ? f.rule.code : null, typed: Boolean(f?.rule) && !known, text: f?.rule && !known ? f.rule.code : '' } });
  };
  const saveFoul = () => {
    const b = ui.box;
    const d = b.draft;
    const rule = draftRule(d);
    if (d.typed && !rule) return;
    if (b.id === null) addFoul(d.side, d.kind, d.team, rule);
    else {
      const f = { side: d.side, kind: d.kind, team: d.team };
      calls.add('/api/foul/change', { foulId: b.id, matchKey: key(), version: b.version, ...f, rule }, `${words(f)}, changed`, { points: m().points[/** @type {'minor'} */ (d.kind)], to: other(d.side), rule: ruleOf(rule) });
    }
    close();
  };
  /** @param {string | null} sideId @param {any} [c] a card to change */
  const openCard = (sideId, c) => {
    const known = c && crew().rules.some((/** @type {any} */ r) => r.code === c.rule.code);
    const s = sideId ?? '';
    open({ kind: 'card', id: c?.cardId ?? null, version: c?.version ?? 0, side: c?.side ?? s, team: c ? c.team : (ui.pick[s] ?? null), card: c?.given ?? '', rule: known ? c.rule.code : null, typed: Boolean(c) && !known, text: c && !known ? c.rule.code : '' });
  };
  const saveCard = () => {
    const b = ui.box;
    const rule = b.typed ? b.text.trim() : b.rule;
    if (!rule) return;
    const t = atNow();
    const e = cardEffect(m(), b.side, b.team, b.card, cards(), b.id);
    const team = wholeAlliance(m()) ? null : b.team;
    const body = { cardId: b.id ?? callId('c'), version: b.version + 1, matchKey: key(), side: b.side, team, card: b.card, rule, matchClock: t.sent };
    const says = `${m().short} ${e.who} ${/** @type {any} */ (RULE_WORDS)[b.card]} card, ${rule}`;
    const show = { card: e.red ? 'red' : b.card, second: e.second, rule: ruleOf(rule), clock: t.text, alliance: side(b.side).alliance };
    if (b.side) ui.pick[b.side] = null;
    close();
    withPin('GIVE THE CARD', '/api/card/give', body, () => calls.add('/api/card/give', body, says, show));
  };

  // ---- parts

  /** @param {import('../shared/crew-parts.js').Trouble} [st] */
  const top = (st = offline ? 'link' : '') => bar({
    who: 'HEAD REFEREE', match: m()?.short ?? '', st,
    link: !offline,
    // STOP keeps its own place, so a tap on PLACES never lands on a STOP that just came.
    right: m()?.state === 'running' || pubOf()?.state === 'running' || ui.stopping ? [stopBtn()] : [crew() && m()?.state !== 'aborted' ? btn('hld', () => open({ kind: 'places' }), icon('ppl'), 'PLACES') : null, h('span', { class: 'stm-room' })],
  });
  /** @param {boolean} [beside] next to a question box, which covers the bar */
  const stopBtn = (beside = false) => {
    const b = beside ? h('button', { type: 'button', class: 'stm beside', 'aria-label': 'Stop match' }, icon('stop'), 'STOP') : h('button', { type: 'button', class: 'stm' }, icon('stop'), offline ? h('span', {}, 'STOP MATCH', h('small', {}, 'CALL IT OUT')) : ui.stopping ? 'STOPPING' : 'STOP MATCH');
    // The press itself stops, not the lifting of the finger, and no shut tap holds it.
    b.addEventListener('pointerdown', () => void stop());
    b.addEventListener('click', (e) => {
      if (/** @type {MouseEvent} */ (e).detail === 0 || !e.isTrusted) void stop();
    });
    return b;
  };
  const cardOf = (/** @type {any} */ s, /** @type {string} */ team) => {
    const now = cards().find((c) => c.side === s.id && c.team === team && c.card !== 'warning');
    return now ? (now.card === 'red' ? (now.wait && offline ? 'wait' : 'red') : 'yellow') : s.yellow.includes(team) ? 'yellow' : undefined;
  };
  const savedNote = () => (unsent(calls.calls).length || ((offline || full) && taps.length) ? (calls.disk || full) && !offline ? note('warn', DISK_NOTE, 'bad') : note('clock', offline ? 'SAVED ON THIS TABLET' : 'SENDING', 'bad') : offline ? note('nolink', 'NO LINK', 'bad') : null);
  const redCards = () => {
    const n = cards().filter((c) => c.card === 'red').length;
    return n ? h('span', { class: 'card1' }, cardMark('red'), some(n, 'RED CARD', 'RED CARDS')) : null;
  };

  /** Cards given here to an alliance that plays another match now. */
  const awayRows = () => (m().cardsAway ?? []).map((/** @type {string} */ says) => h('div', { class: 'r ask' }, h('span', { class: 'hi7' }, icon('warn')), h('span', { class: 'to' }, says)));
  /** @param {any} c */
  const cardRow = (c) => {
    const s = side(c.side);
    const mark = c.card === 'warning' ? icon('talk') : c.second ? [cardMark('yellow'), '+', cardMark('yellow'), '=', cardMark('red')] : cardMark(c.card);
    return h(
      'div',
      { class: `r cd ${tone(c.side)}${c.team === null ? ' al8' : ''}` },
      h('span', { class: 's' }, c.side.toUpperCase()),
      h('span', {}, c.team ?? sideName(m(), s)),
      h('span', { class: 'eqs' }, ...[mark].flat()),
      h('span', { class: 'to' }, c.card === 'warning' ? 'WARNING' : `${c.card.toUpperCase()} CARD`),
      h('span', { class: 'rl' }, [c.rule?.code, c.rule?.label].filter(Boolean).join(' ')),
      c.wait && offline ? waits() : null,
      stays(`change ${c.cardId}`, btn('', () => openCard(null, c), icon('pen'), 'CHANGE')),
      stays(`back ${c.cardId}`, btn('un', () => open({ kind: 'back', card: c }), icon('undo'), 'TAKE BACK')),
    );
  };
  const rowOf = (/** @type {any} */ f) => foulRow(f, { change: () => openFoul(f), undo: () => remove(f, false) });

  // ---- during the match

  const matchPage = () => {
    const match = m();
    const stopped = match.state === 'aborted';
    const st = offline ? 'link' : stopped ? 'stop' : '';
    const half = (/** @type {any} */ s) => {
      const name = sideName(match, s);
      const flag = (/** @type {'minor' | 'major'} */ kind) => stays(`${s.id} ${kind}`, enterBtn(kind === 'major' ? 'maj' : '', begun() ? () => { if (!newPress(`${s.id} ${kind}`)) return; addFoul(s.id, kind, ui.pick[s.id] ?? null, null); redraw(); } : null, icon(begun() ? 'flag' : 'lock'), kind.toUpperCase()));
      return h(
        'section',
        { class: `hh ${tone(s.id)}` },
        h('div', { class: 's' }, h('span', { class: `lab${name.startsWith('ALLIANCE') ? ' al1' : ''}` }, name, s.allianceYellow ? cardMark('yellow') : null), h('span', { class: 'num' }, live(() => String(score(s))))),
        h('div', { class: 'lab fb2' }, `FOUL BY ${s.id.toUpperCase()}`, s.sitsOut?.length ? h('span', { class: 'sit' }, `${s.sitsOut.join(', ')} SITS OUT`) : null),
        teams(s.teams, (t) => ({ on: ui.pick[s.id] === t, card: cardOf(s, t) }), (t) => { ui.pick[s.id] = ui.pick[s.id] === t ? null : t; redraw(); }),
        h('div', { class: 'fl' }, flag('minor'), flag('major'), fun() ? null : stays(`${s.id} card`, btn('', () => openCard(s.id), h('i', { class: 'crd b' }), 'CARD'))),
      );
    };
    const list = liveFouls();
    const mine = unsent(calls.calls);
    const waitingCards = mine.filter((c) => c.path.startsWith('/api/card')).length;
    const n = only() ? Object.values(crew().count?.total ?? {}).reduce((a, c) => a + /** @type {any} */ (c).minor + /** @type {any} */ (c).major, 0) : list.length;
    const t = crew().tablets;
    return [
      top(st),
      band(st, waitingCards ? `${some(waitingCards, 'CARD')}, ${some(mine.length - waitingCards, 'FOUL')} NOT SENT` : mine.length ? `${mine.length} NOT SENT` : 'FOULS KEPT HERE', 'NO LINK, LAST KNOWN'),
      ...match.sides.map(half),
      plate({ y: st ? 200 : 148, w: 290, h: st ? 128 : 140, size: st ? 58 : 62, clock, st, per: (c) => (/^(shift|end)/i.test(c.periodId ?? '') ? c.periodLabel : c.robotPhase === 'auto' ? 'AUTO' : c.robotPhase === 'teleop' ? 'TELEOP' : ''), bar: o.season() }),
      h(
        'section',
        { class: 'log' },
        btn('all', only() ? null : () => open({ kind: 'all' }), h('b', { class: 'num' }, String(n)), h('span', { class: 'lab' }, n === 1 ? 'FOUL' : 'FOULS'), only() ? null : h('small', {}, 'SEE ALL')),
        h('div', { class: 'rs', 'data-scroll': 'log' }, ...awayRows(), ...cards().map(cardRow), ...list.map(rowOf), ...(cards().length + list.length ? [] : [h('div', { class: 'r' }, h('span', { style: 'grid-column:1/-1' }, only() ? 'This event counts fouls only.' : 'No fouls yet.'))])),
      ),
      stopped && fun()
        ? foot([savedNote()], [h('span', { class: 'nx' }, icon('clock'), 'THE DESK ENDS IT')])
        : stopped
        ? foot([btn('ghost', busy ? null : () => open({ kind: 'replay', why: -1, text: '', cards: {} }), icon('redo'), 'REPLAY...'), savedNote()], [btn('go', busy || offline ? null : () => void act('resume', '/api/match/resume', { matchKey: key() }), 'SCORE WHAT WAS PLAYED')])
        : foot([savedNote() ?? h('span', {}, h('span', { class: t.here < t.of ? 'bad' : 'ok' }, icon(t.here < t.of ? 'nolink' : 'link')), `${t.here} OF ${t.of}${goalLine() ? '' : ' LINKED'}`), goalLine() ?? nextNote()], [locked('REVIEW', offline ? 'NEEDS LINK' : 'AFTER MATCH')]),
    ];
  };
  /** Whose goal is on, in a season where they take turns: one tap confirms what the counts say, or changes it. Every screen follows. */
  const goalLine = () => {
    const pack = o.season()?.pack;
    const rule = pack?.goalShifts;
    const p = pubOf();
    const now = pack?.periods.find((/** @type {any} */ x) => x.id === clock().periodId);
    if (!rule || p?.state !== 'running' || offline || !now || now.robotPhase !== 'teleop') return null;
    const n = rule.periods.indexOf(now.id);
    // Before the first shift it asks about that one; after the last one both are on.
    if (n < 0 && now.endSec > Math.min(...pack.periods.filter((/** @type {any} */ x) => rule.periods.includes(x.id)).map((/** @type {any} */ x) => x.startSec))) return null;
    const other = (/** @type {string} */ s) => m().sides.find((/** @type {any} */ x) => x.id !== s).id;
    const turn = (/** @type {string} */ s) => (n > 0 && n % 2 === 1 ? other(s) : s);
    const say = (/** @type {string} */ s) => () => void act('goal', '/api/match/goal-first', { matchKey: key(), startedAt: p.startedAt, first: turn(s) });
    const off = Boolean(busy);
    if (!p.goalFirst) return h('span', { class: 'gfirst' }, h('b', {}, `${rule.goal} ON ${n < 0 ? 'FIRST' : 'NOW'}?`), ...m().sides.map((/** @type {any} */ s) => btn(tone(s.id), off ? null : say(s.id), s.id.toUpperCase())));
    const on = turn(p.goalFirst.side);
    return h('span', { class: 'gfirst' }, h('b', { class: tone(on) }, `${on.toUpperCase()} ${rule.goal} ${n < 0 ? 'FIRST' : 'ON'}`), p.goalFirst.by === 'referee' ? null : btn('go', off ? null : say(on), icon('check'), 'OK'), btn('ghost', off ? null : say(other(on)), icon('swap'), 'SWITCH'));
  };
  const nextNote = () => {
    const n = crew()?.next;
    return n && n.inMatches <= 1 ? h('span', {}, h('span', { class: 'ok' }, icon('swap')), 'PLACES MOVE NEXT') : null;
  };

  // ---- the review

  /** Everything the review still asks for, as rows over the fouls. */
  const askRows = () => {
    const c = crew();
    const v = rv.view;
    const label = (/** @type {string} */ p) => {
      const i = v.paths[p] ?? {};
      return [i.side ? i.side.toUpperCase() : '', i.team ?? '', short(i.label ?? p)].filter(Boolean).join(' ');
    };
    const station = (/** @type {string} */ id) => c.now.find((/** @type {any} */ x) => x.placeId === id)?.label ?? rv.stations.find((/** @type {any} */ s) => s.stationId === id)?.label ?? id;
    /** @type {any[]} */
    const out = [];
    const back = c.submit.sentBack;
    if (c.submit.state === 'sentBack' && back) out.push(h('div', { class: 'r ask' }, h('span', { class: 'hi7' }, icon('undo')), h('span', { class: 'to' }, `THE DESK SENT IT BACK: ${/** @type {any} */ (SENT_BACK)[back.reason] || back.text || 'OTHER'}`)));
    if (c.submit.state === 'changed') out.push(h('div', { class: 'r ask' }, h('span', { class: 'hi7' }, icon('warn')), h('span', { class: 'to' }, 'SOMETHING CHANGED. LOOK, THEN SEND IT AGAIN')));
    for (const d of v.differences.filter((/** @type {any} */ x) => !x.settled)) {
      const kind = v.paths[d.path]?.kind;
      out.push(h('div', { class: `r df ${tone(v.paths[d.path]?.side ?? '')}`, style: `grid-template-columns:1fr repeat(${d.values.length + 1},auto)` }, h('span', { class: 'to' }, label(d.path)), ...d.values.map((/** @type {any} */ x) => btn('', () => void adjust(d.path, x.value, `Settled as ${station(x.stationId)} counted`), station(x.stationId), h('b', { class: 'num' }, valueText(x.value, kind)))), btn('', () => typeValue(d.path), icon('pen'), 'TYPE')));
    }
    for (const o of v.overLimits ?? []) {
      out.push(h('div', { class: `r ask ${tone(o.side)}` }, h('span', { class: 'hi7' }, icon('warn')), h('span', { class: 'to' }, `${o.side.toUpperCase()} ${short(o.label)}: ${o.paths.length} robots, at most ${o.most}`), btn('', () => open({ kind: 'scores', only: o.paths, most: o.most }), icon('pen'), 'PICK')));
    }
    for (const l of v.lostUnset ?? []) {
      out.push(h('div', { class: 'r ask' }, h('span', { class: 'hi7' }, icon('nolink')), h('span', { class: 'to' }, `${station(l.stationId)}: ${some(l.paths.length, 'number')} missing`), btn('', () => open({ kind: 'scores', only: l.paths }), icon('pen'), 'TYPE'), btn('', () => open({ kind: 'zero', lost: l, label: station(l.stationId) }), 'ZERO')));
    }
    if (c.redFirst) {
      const same = c.redFirst.first === 'same';
      const s = same ? null : side(c.redFirst.first);
      const at = cards().find((x) => x.card === 'red' && (same || x.side === c.redFirst.first))?.clock;
      out.push(h('div', { class: 'r od' }, h('span', { class: 'to' }, same ? 'RED CARDS' : 'FIRST RED CARD'), h('span', { class: 'eqs' }, cardMark('red'), same ? cardMark('red') : null, h('b', {}, same ? 'SAME TIME' : sideName(m(), s))), h('span', { class: 'at' }, at ?? ''), h('span', { class: 'to ls' }, same ? 'TIE, PLAY AGAIN' : `${sideName(m(), s)} LOSES`), btn('', () => open({ kind: 'first', on: c.redFirst.first }), icon('pen'), 'CHANGE')));
    }
    for (const n of v.noShows ?? []) out.push(h('div', { class: 'r ask' }, h('span', { class: 'hi7' }, icon('warn')), h('span', { class: 'to' }, `Team ${n.team} is a no-show. ${n.counts === 'zero' ? 'It gets 0 points and 0 ranking points.' : 'This match does not count for it.'}`)));
    out.push(...awayRows());
    for (const x of cards()) {
      out.push(cardRow(x));
      // The foul is on its way once it is added here, also with no link.
      if (x.noMajorFoul && !liveFouls().some((f) => f.side === x.side && f.kind === 'major')) out.push(h('div', { class: 'r ask' }, h('span', { class: 'hi7' }, icon('flag')), h('span', { class: 'to' }, `${x.rule.code} IS ALSO A MAJOR FOUL`), btn('', () => { addFoul(x.side, 'major', x.team, x.rule.code); redraw(); }, icon('plus'), `ADD IT, +${m().points.major} ${other(x.side).toUpperCase()}`)));
    }
    return out;
  };
  /** @param {string} path @param {any} value @param {string} reason */
  const adjust = (path, value, reason) => act('adjust', '/api/review/adjust', { matchKey: key(), values: { [path]: value }, saw: sawValues([path], rv.view.entries), reason });
  /** @param {string} path */
  const typeValue = (path) => {
    const i = rv.view.paths[path] ?? {};
    open({ kind: 'value', path, back: ui.box, pad: { text: String(rv.view.flat[path] ?? 0), fresh: true }, info: i });
  };

  const pressTalked = (/** @type {any} */ p) => void act('vote', '/api/referee/vote', { matchKey: key(), startedAt: m().startedAt, vote: 'talked', placeId: p.id });
  const peopleParts = (/** @type {ReturnType<typeof peopleOf>} */ people) => {
    const todo = people.filter((p) => p.state === 'dn' || p.state === 'wt' || p.state === 'nl');
    const rest = people.filter((p) => !todo.includes(p));
    const pic = { up: 'up', talk: 'talk', wo: 'clock', dn: 'down', wt: 'clock', nl: 'nolink' };
    const go = (/** @type {any} */ p) => (p.state === 'dn' ? [`WE TALKED`, () => pressTalked(p)] : p.go ? ['GO WITHOUT', () => open({ kind: 'without', who: p })] : null);
    if (todo.length && todo.length <= 2 && rest.length) {
      return [
        h('section', { class: 'refs', style: todo.length === 1 ? 'grid-template-columns:1fr' : '' }, ...todo.map((p) => {
          const g = /** @type {[string, () => void] | null} */ (go(p));
          return h('div', { class: `rc ${p.state}` }, h('div', { class: 'ic' }, icon(/** @type {any} */ (pic)[p.state])), h('div', { class: 'n' }, p.label, h('span', {}, p.says)), g ? btn('', busy ? null : g[1], p.state === 'dn' ? icon('talk') : null, g[0]) : h('div', { class: 'wn num' }, `WAITING 0:${String(Math.min(59, p.sec)).padStart(2, '0')}`));
        })),
        h('section', { class: 'okr', style: `grid-template-columns:repeat(${rest.length},1fr)` }, ...rest.map((p) => h('div', { class: p.state }, icon(/** @type {any} */ (pic)[p.state]), h('b', {}, p.label), rest.length < 5 ? h('span', {}, p.says) : null))),
      ];
    }
    // Six chips are narrow: the short words.
    const brief = (/** @type {any} */ p) => (people.length > 5 ? p.says.replace('went without', 'without').replace(/ since .*/, '') : p.says);
    return [h('section', { class: `okr top${people.length > 5 ? ' six' : ''}`, style: `grid-template-columns:repeat(${people.length},1fr)` }, ...people.map((p) => {
      const g = todo.includes(p) ? /** @type {[string, () => void] | null} */ (go(p)) : null;
      const kids = [icon(/** @type {any} */ (pic)[p.state]), h('b', {}, p.label), h('span', {}, p.state === 'wt' && p.sec && !g ? `waiting 0:${String(Math.min(59, p.sec)).padStart(2, '0')}` : brief(p)), g ? h('span', { class: 'do' }, g[0]) : null];
      return g ? btn(`${p.state} has`, busy ? null : g[1], ...kids) : h('div', { class: p.state }, ...kids);
    }))];
  };

  /** What the list showed when it was looked at to its end. A new or changed foul asks again. */
  const listKey = () => (only() ? JSON.stringify(crew().count?.total) : fouls().map((f) => `${f.foulId}.${f.version}.${f.removed ? 0 : 1}`).join());
  const allSeen = () => ui.seen === `${key()}|${listKey()}`;
  const sawAll = () => {
    ui.seen = `${key()}|${listKey()}`;
    redraw();
  };

  const scoreBar = () => {
    const openScore = crew().submit.blockers.some((/** @type {any} */ b) => b.code === 'toPick') || peopleOf(crew(), rv).some((p) => p.scorer && p.state !== 'up' && p.state !== 'wo');
    return m().sides.map((/** @type {any} */ s) => h('section', { class: `sc ${tone(s.id)}${openScore ? ' op' : ''}` }, h('span', { class: 'lab' }, sideName(m(), s), openScore ? h('small', {}, 'NOT SETTLED') : null), h('span', { class: 'num' }, s.played === undefined ? null : cardMark('red'), String(s.score), s.played === undefined ? null : h('small', { class: 'pl' }, `PLAYED ${s.played}`))));
  };
  const endPlate = () => plate({ y: 122, w: 210, h: 100, size: 54, clock, st: offline ? 'link' : m().stopped ? 'stop' : '', per: m().stopped ? 'STOPPED' : '' });

  const reviewPage = () => {
    const c = crew();
    const people = peopleOf(c, rv);
    const asks = askRows();
    // Two rows stand still over the list; more of them go into it.
    const fixed = asks.slice(0, 2);
    const inside = asks.slice(2);
    const at = `calc(314px + ${fixed.length} * var(--row))`;
    const list = fouls();
    const none = list.length === 0 && !only();
    const n = liveFouls().length;
    /** @type {any} */
    let middle;
    if (only()) {
      const total = withCount();
      middle = [
        h('section', { class: 'tl2', style: `--top:${at}` }, ...m().sides.map((/** @type {any} */ s) => {
          const t = { minor: (total[s.id]?.minor ?? 0) + onWay(s.id, 'minor'), major: (total[s.id]?.major ?? 0) + onWay(s.id, 'major') };
          const no = busy && busy !== 'total';
          return h('div', { class: tone(s.id) }, h('h2', { class: 'num' }, h('span', {}, `FOULS BY ${s.id.toUpperCase()}`), h('span', { class: 'gv' }, `+${t.minor * m().points.minor + t.major * m().points.major} ${other(s.id).toUpperCase()}`)), ...(/** @type {const} */ (['minor', 'major'])).map((k) => h('div', { class: 'k4' }, h('span', { class: 'lab' }, k.toUpperCase()), repeats(named('One less', btn('gh', no || t[k] < 1 ? null : () => void addTotal(s.id, k, -1), icon('minus'))), `${s.id} ${k} -1`), h('b', { class: 'num' }, String(t[k])), repeats(named('One more', btn('act', no ? null : () => void addTotal(s.id, k, 1), icon('plus'))), `${s.id} ${k} +1`))));
        })),
      ];
    } else if (none && !inside.length) {
      middle = [h('section', { class: `nof${fixed.length > 0 ? ' lo' : ''}`, style: `--top:${at}` }, icon('flag'), h('div', { class: 'num' }, 'NO FOULS'), allSeen() ? h('span', { class: 'lab', style: 'color:var(--go);font-size:26px' }, 'CHECKED') : btn('go', sawAll, 'NO FOULS IS RIGHT'))];
    } else {
      const box = scrollList('rv', 'rs', [...inside, ...list.map(rowOf), ...(none ? [h('div', { class: 'r' }, h('span', { style: 'grid-column:1/-1' }, 'No fouls.'))] : [])], (below) => {
        if (below === 0 && !allSeen() && !ui.box) return sawAll();
        if (below === ui.below) return;
        ui.below = below;
        redraw();
      });
      middle = [h('section', { class: `log rvl${fixed.length > 1 ? ' s2' : ''}`, style: `--top:${at}` }, btn('all', () => box.more(), h('b', { class: 'num' }, String(n)), h('span', { class: 'lab' }, n === 1 ? 'FOUL' : 'FOULS'), ui.below > 0 ? h('span', { class: 'mo' }, `${ui.below} MORE`, icon('dnar')) : h('span', { class: 'mo sn' }, icon('check'), 'ALL SEEN')), box.el)];
    }
    const seen = only() || allSeen();
    const drawn = { matchKey: key(), fingerprint: c.submit.fingerprint, allSeen: seen };
    const blocks = c.submit.blockers;
    const word = { talk: 'down', waiting: 'clock', noLink: 'nolink', toPick: 'warn', notOver: 'clock' };
    const ready = people.filter((p) => p.state === 'up').length;
    const talked = people.filter((p) => p.state === 'talk').length;
    const without = people.filter((p) => p.state === 'wo').length;
    const free = blocks.length === 0 && seen && !unsent(calls.calls).length && !offline;
    return [
      top(),
      ...scoreBar(),
      endPlate(),
      ...peopleParts(people),
      ...(only() && inside.length
        ? [h('section', { class: 'cards', 'data-scroll': 'asks', style: 'top:314px;height:calc(2 * var(--row) - 8px);overflow-y:auto;display:grid;gap:8px;align-content:start' }, ...asks)]
        : fixed.map((r, i) => h('section', { class: 'cards', style: `top:calc(314px + ${i} * var(--row))` }, r))),
      ...middle,
      h('section', { class: `tools${only() || fun() ? ' t2' : ''}` }, only() ? null : btn('', () => openFoul(null), icon('plus'), 'ADD FOUL'), fun() ? null : btn('', () => openCard(null), h('i', { class: 'crd' }), 'CARD'), btn('', () => open({ kind: 'scores' }), icon('list'), 'ALL SCORES')),
      foot(
        [
          savedNote(),
          ...blocks.map((/** @type {any} */ b) => note(/** @type {any} */ (word)[b.code], b.says, 'bad')),
          ...(blocks.length ? [] : [ready ? note('up', `${ready} READY`) : null, talked ? note('talk', `${talked} TALKED`) : null, without ? note('clock', `${without} WITHOUT`, '') : null]),
          seen ? null : none ? note('flag', 'NO FOULS?', 'bad') : btn('n see', () => app.querySelector?.('[data-scroll="rv"]')?.scrollBy({ top: 220, behavior: 'smooth' }), icon('flag'), `${Math.max(1, ui.below)} TO SEE`),
          c.count && !c.count.agrees ? note('warn', 'COUNTS DIFFER', 'bad') : null,
          blocks.length > 2 ? null : redCards(),
        ],
        [free && !busy && !taps.length ? sends(stays('submit', btn('go', () => submit(drawn), icon('send'), 'SUBMIT TO DESK'))) : busy === 'submit' ? stays('submit', locked('SENDING')) : locked('SUBMIT TO DESK')],
      ),
    ];
  };
  const withCount = () => crew()?.count?.total ?? {};
  /** The taps on the totals that the core does not have yet. A tap never waits for the one before it. @type {Array<{ run: string, side: string, kind: 'minor' | 'major', by: number }>} */
  let taps = [];
  /** The last total that went out, until its answer is here: the core may have it. `n`: how many of the taps are in it. @type {{ run: string, side: string, kind: 'minor' | 'major', value: number, n: number } | null} */
  let tried = null;
  const runNow = () => `${key()}|${m()?.startedAt ?? ''}`;
  // The taps stay on the tablet, so a reload loses none.
  const kept = load('totals', { taps, tried });
  if (kept.taps?.length && kept.taps.every((/** @type {any} */ t) => t.run === runNow())) ({ taps, tried } = kept);
  const keepTaps = () => save('totals', { taps, tried });
  /** Takes out the first taps, of one number or of all. @param {number} n @param {{ side: string, kind: string }} [of] */
  const dropTaps = (n, of) => {
    let left = n;
    taps = taps.filter((t) => !((!of || (t.side === of.side && t.kind === of.kind)) && left-- > 0));
    tried = null;
    keepTaps();
  };
  /** A total whose answer was lost: the core has it when it shows it. */
  const hadTotal = () => {
    if (tried && tried.run === runNow() && withCount()[tried.side]?.[tried.kind] === tried.value) dropTaps(tried.n, tried);
  };
  const onWay = (/** @type {string} */ s, /** @type {string} */ kind) => taps.filter((t) => t.run === runNow() && t.side === s && t.kind === kind).reduce((n, t) => n + t.by, 0);
  let counting = false;
  /** @param {string} s @param {'minor' | 'major'} kind @param {number} by */
  const addTotal = async (s, kind, by) => {
    taps.push({ run: runNow(), side: s, kind, by });
    keepTaps();
    redraw();
    if (!offline) await sendTotals();
  };
  /** Sends the taps that wait. With no link they stay, and go when the next answer comes. */
  const sendTotals = async () => {
    if (counting || !taps.length) return;
    counting = true;
    let wait = false;
    while (taps[0] && !wait) {
      const { side, kind: k } = taps[0];
      const n = taps.filter((t) => t.side === side && t.kind === k).length;
      const rest = () => dropTaps(n, { side, kind: k });
      const sum = onWay(side, k);
      const saw = withCount()[side]?.[k] ?? 0;
      const value = Math.max(0, saw + sum);
      if (sum === 0) rest();
      else if (busy) await new Promise((done) => setTimeout(done, 50));
      // One the core refuses takes the taps after it along: they were made on a number that is wrong.
      else {
        let moved = '';
        tried = { run: runNow(), side, kind: k, value, n };
        keepTaps();
        await act('total', '/api/foul/total', { matchKey: key(), startedAt: m().startedAt, side, kind: k, value, saw }, () => { full = false; Object.assign(withCount()[side] ?? {}, { [k]: value }); if (tried) rest(); had = asked + 1; }, (r) => {
          had = asked + 1;
          wait = answerOf(r) === 'wait';
          full = r.code === 'diskRefused';
          // Also when the same total came twice, as a browser may send it. The next answer shows which it was.
          if (r.code === 'changed') moved = r.says ?? '';
          else if (!wait) dropTaps(taps.length);
          return wait || r.code === 'changed';
        });
        if (offline) wait = true;
        else if (moved && tried) {
          dropTaps(taps.length);
          ui.line = { bad: true, text: moved };
        }
      }
    }
    counting = false;
    redraw();
  };
  /** @param {{ matchKey: string, fingerprint: string, allSeen: boolean }} drawn what the page showed: the newest answer may hold a score nobody saw yet */
  const submit = (drawn) => void act('submit', '/api/review/submit', drawn);

  const donePage = (/** @type {'sent' | 'posted' | 'practice'} */ p) => {
    const people = peopleOf(crew(), rv);
    const n = (/** @type {string} */ s) => people.filter((x) => x.state === s).length;
    const count = only() ? Object.values(withCount()).reduce((a, c) => a + /** @type {any} */ (c).minor + /** @type {any} */ (c).major, 0) : liveFouls().length;
    const chips = p === 'practice' ? [] : [n('up') ? h('span', {}, icon('up'), `${n('up')} ready`) : null, n('talk') ? h('span', {}, icon('talk'), `${n('talk')} talked`) : null, n('wo') ? h('span', { class: 'wo' }, icon('clock'), `${n('wo')} without`) : null];
    return [
      top(),
      ...scoreBar(),
      endPlate(),
      h('section', { class: 'done' }, icon(p === 'practice' ? 'flag' : 'check'), h('div', { class: 'num' }, { sent: 'SENT TO THE DESK', posted: 'OFFICIAL', practice: 'PRACTICE' }[p]), h('div', { class: 'ln' }, ...chips, h('span', {}, icon('flag'), some(count, 'foul')), ...cards().filter((c) => c.card === 'red').map((c) => h('span', {}, cardMark('red'), `${c.team ?? sideName(m(), side(c.side))} RED CARD`))), p === 'posted' ? movePlate() : null),
      p === 'sent'
        ? foot([btn('ghost', busy || offline ? null : () => void act('back', '/api/review/take-back', { matchKey: key(), fingerprint: crew().submit.fingerprint }), icon('back'), 'BACK TO REVIEW')], [h('span', { class: 'nx' }, icon('clock'), 'DESK POSTS NEXT')])
        : foot([btn('ghost', () => open({ kind: 'places' }), icon('ppl'), 'PLACES')], [h('span', { class: 'nx' }, icon('clock'), p === 'practice' ? 'THE DESK ENDS IT' : 'WAIT FOR THE NEXT MATCH')]),
    ];
  };
  /** The places after the post, when they just moved or move next. */
  const movePlate = () => {
    const f = fieldOf();
    return f ? h('div', { class: `plc${f.now.length === 2 ? ' p2' : ''}`, style: 'margin-top:10px' }, ...f.now.map((/** @type {any} */ x) => h('div', { class: placeSide(x), style: 'height:96px' }, x.label, h('small', {}, person(x))))) : null;
  };

  const fieldOf = () => (crewPage?.fields ?? []).find((/** @type {any} */ f) => !m() || f.fieldId === m().fieldId) ?? crewPage?.fields?.[0] ?? null;
  const placeSide = (/** @type {any} */ x) => (/BLUE/.test(x.label) ? 'blue' : /RED/.test(x.label) ? 'red' : '');
  const person = (/** @type {any} */ x) => x.name ?? (x.refereeId ? `Referee ${/(\d+)(?:-\d+)?$/.exec(x.refereeId)?.[1] ?? x.refereeId}` : 'Nobody');

  const idlePage = () => {
    const f = fieldOf();
    return [
      bar({ who: 'HEAD REFEREE', match: '', right: [], st: offline ? 'link' : '' }),
      h('section', { class: 'idle' }, ...(f ? [h('h1', {}, 'Places for the next match'), ...placesParts(f)] : [h('h1', {}, 'No match on the field')])),
      foot([offline ? note('nolink', 'NO LINK', 'bad') : note('check', 'READY')], [locked('WAIT', 'FOR THE MATCH')]),
    ];
  };

  /** Who stands where now and next, and how often they move. @param {any} f */
  const placesParts = (f) => {
    const b = ui.box?.kind === 'places' ? ui.box : (ui.places ??= {});
    const now = b.now ?? f.now;
    const closed = f.closed;
    const swap = (/** @type {number} */ i) => {
      if (b.from === undefined || b.from === null) b.from = i;
      else {
        const a = b.from;
        b.from = null;
        if (a !== i) {
          const places = Object.fromEntries(now.map((/** @type {any} */ x, /** @type {number} */ k) => [x.placeId, now[k === a ? i : k === i ? a : k].refereeId]));
          void act('places', '/api/crew/places', { fieldId: f.fieldId, places });
        }
      }
      redraw();
    };
    const rot = f.rotation;
    const step = (/** @type {'qualification' | 'playoff'} */ k, /** @type {string} */ label) => {
      const set = (/** @type {number} */ n) => void act('rotation', '/api/crew/rotation', { fieldId: f.fieldId, qualification: rot.qualification, playoff: rot.playoff, [k]: n });
      return h('div', { class: 'stp' }, h('span', {}, label), repeats(named('Less', btn('', busy || rot[k] < 1 ? null : () => set(rot[k] - 1), icon('minus'))), `${k} -1`), h('b', { class: 'num' }, rot[k] === 0 ? 'NEVER' : rot[k] === 1 ? 'EVERY MATCH' : `EVERY ${rot[k]}`), repeats(named('More', btn('', busy || rot[k] >= 20 ? null : () => set(rot[k] + 1), icon('plus'))), `${k} +1`));
    };
    // Around the field, seen from above with the scoring table at the bottom and blue on the left.
    const way = (/** @type {'clockwise' | 'counterclockwise'} */ d, /** @type {string} */ label) => btn(rot.direction === d ? 'on' : '', busy || rot.direction === d ? null : () => void act('rotation', '/api/crew/rotation', { fieldId: f.fieldId, qualification: rot.qualification, playoff: rot.playoff, direction: d }), label);
    const next = f.next;
    return [
      h('div', { class: `plc${now.length === 2 ? ' p2' : ''}` }, ...now.map((/** @type {any} */ x, /** @type {number} */ i) => {
        const to = next?.places.find((/** @type {any} */ p) => p.refereeId === x.refereeId && x.refereeId);
        const kids = [x.label, h('small', {}, person(x)), to && to.placeId !== x.placeId ? h('small', {}, `then ${to.label}`) : null];
        return closed ? h('div', { class: placeSide(x) }, ...kids) : btn(`${placeSide(x)}${b.from === i ? ' on' : ''}`, busy ? null : () => swap(i), ...kids);
      })),
      h('p', { style: 'font:600 22px var(--body);text-align:center' }, closed ?? (typeof b.from === 'number' ? 'Now tap the place to change with.' : 'Tap two places to change them.'), next ? ` They move ${next.inMatches <= 1 ? 'after this match' : `in ${next.inMatches} matches`}.` : ''),
      step('qualification', 'MOVE IN QUALIFICATION'),
      step('playoff', 'MOVE IN PLAYOFFS'),
      now.length > 2 && rot.direction ? h('div', { class: 'stp way' }, h('span', {}, 'DIRECTION'), way('clockwise', 'CLOCKWISE'), way('counterclockwise', 'COUNTERCLOCKWISE')) : null,
    ];
  };

  // ---- question boxes

  const boxOf = () => {
    const b = ui.box;
    if (!b) return [];
    const two = (/** @type {any} */ a, /** @type {any} */ c) => h('div', { class: 'da two2' }, a, c);
    const cancel = btn('gh', close, 'CANCEL');
    switch (b.kind) {
      case 'foul':
        return foulBox({ title: b.id === null ? 'Add a foul' : 'Change a foul', says: b.says, draft: b.draft, sides: m().sides, points: m().points, rules: crew().rules, change: redraw, cancel: close, remove: b.id === null ? null : () => { remove({ foulId: b.id, version: b.version, ...b.draft }, true); close(); }, save: saveFoul });
      case 'card':
        return cardBox(b, cancel);
      case 'back':
        return ask('Take this card back?', m().short, h('div', { class: 'r cd', style: 'grid-template-columns:auto auto 1fr' }, cardMark(b.card.card === 'red' ? 'red' : 'yellow'), h('b', {}, b.card.team ?? sideName(m(), side(b.card.side))), h('span', {}, b.card.rule?.code ?? '')), whys([['WRONG TEAM', 'Another one did it'], ['WRONG CARD', 'Color or rule'], ['NO CARD', 'After a second look']], b.on ?? -1, (i) => { b.on = i; redraw(); }), two(btn('gh', close, 'KEEP IT'), b.on === undefined ? btn('lockd', null, icon('lock'), 'SAY WHY FIRST') : btn('go', () => {
          const why = ['Wrong team', 'Wrong card or rule', 'No card after a second look'][b.on];
          const body = { cardId: b.card.cardId, version: b.card.version, reason: why };
          close();
          withPin('TAKE BACK THE CARD', '/api/card/take-back', body, () => calls.add('/api/card/take-back', body, `Take back the card of ${b.card.team ?? b.card.side.toUpperCase()}`));
        }, icon('undo'), 'TAKE BACK THE CARD')));
      case 'pin':
        return ask('Type the head referee PIN', m().short, b.line ? h('p', { role: 'alert', style: 'font:600 24px/1.3 var(--body);text-align:center' }, b.line) : null, h('div', { class: 'pinb' }, b.input), two(cancel, stays(`pin ${b.go}`, btn('go', busy || offline ? null : () => void sendPin(), b.go))));
      case 'without': {
        const p = b.who;
        return ask(`Go without ${p.label}?`, '', h('div', { class: 'hv' }, p.scorer
          ? h('div', {}, h('span', { class: 'wa2' }, icon('warn')), 'What it sent counts. You type what is missing.')
          : h('div', {}, h('span', { class: 'ok2' }, icon('check')), only() ? 'Its count so far stays.' : `${p.says.split(',')[0]} sent. That counts.`), h('div', {}, h('span', { class: 'no2' }, icon('x')), p.scorer ? 'It never pressed DONE.' : 'No thumbs up.'), p.until ? h('div', {}, h('span', { class: 'wa2' }, icon('warn')), `Calls made after ${p.until} may be missing.`) : null), two(btn('gh', close, 'KEEP WAITING'), btn('go', busy ? null : () => { close(); void (p.scorer ? act('lost', '/api/review/lost', { matchKey: key(), stationId: p.id, reason: `Went on without ${p.label}` }) : act('vote', '/api/referee/vote', { matchKey: key(), startedAt: m().startedAt, vote: 'without', placeId: p.id })); }, `GO WITHOUT ${p.label}`)));
      }
      case 'zero': {
        const v = rv.view;
        return ask(`Count 0 for ${b.label}?`, m().short, h('div', { class: 'hv' }, h('div', {}, h('span', { class: 'wa2' }, icon('warn')), `${some(b.lost.paths.length, 'number')} nobody sent will be 0 or NO.`)), h('div', { class: 'da two3' }, btn('rm', () => { close(); void act('adjust', '/api/review/adjust', { matchKey: key(), values: b.lost.zeros, saw: sawValues(b.lost.paths, v.entries), reason: `${b.label} lost, counted as zero` }); }, 'COUNT 0'), cancel));
      }
      case 'first':
        return firstBox(b, cancel, two);
      case 'replay':
        return replayBox(b, cancel, two);
      case 'agree': {
        const { kind, id, title, lines } = b.q;
        const say = (/** @type {string} */ path, /** @type {any} */ more) => (busy || offline ? null : () => void act('agree', path, { kind, id, ...more }, () => { ui.box = null; }));
        return ask(title, 'The event lead said yes', ...lines.map((/** @type {string} */ x) => h('p', { style: 'font:600 24px/1.3 var(--body);overflow-wrap:anywhere' }, x)), two(btn('gh', say('/api/agree/no', {}), 'NO'), btn('go', say('/api/agree/yes', { who: 'headReferee' }), icon('check'), kind === 'recount' ? 'YES, COUNT AGAIN' : 'YES, THEY ARE LOST')));
      }
      case 'places': {
        const f = fieldOf() ?? { fieldId: m()?.fieldId ?? '1', now: crew().now, next: crew().next, rotation: crew().rotation, closed: 'Places change between matches.' };
        return ask('Places', f.label ?? '', ...placesParts(f), h('div', { class: 'da' }, stays('places done', btn('go', close, 'DONE'))));
      }
      case 'all':
        // High enough that CLOSE never lies over MINOR and MAJOR.
        return ask('All fouls', m().short, h('div', { class: 'lst', style: 'min-height:264px', 'data-scroll': 'all' }, ...cards().map(cardRow), ...fouls().map(rowOf), ...(fouls().length ? [] : [h('p', {}, 'No fouls yet.')])), h('div', { class: 'da' }, btn('go', close, 'CLOSE')));
      case 'scores': {
        const v = rv.view;
        const paths = Object.entries(v.paths).filter(([p, i]) => (b.only ? b.only.includes(p) : /** @type {any} */ (i).entry !== 'headReferee'));
        const col = (/** @type {string | null} */ s) => paths.filter(([, i]) => /** @type {any} */ (i).side === s);
        const order = b.only ? paths : [];
        const [r, bl] = [col('red'), col('blue')];
        if (!b.only) for (let i = 0; i < Math.max(r.length, bl.length); i += 1) order.push(...[r[i], bl[i]].filter((x) => x !== undefined));
        if (!b.only) order.push(...paths.filter(([, i]) => /** @type {any} */ (i).side === null));
        return ask(b.most ? `Pick at most ${b.most}` : b.only ? 'Type what is missing' : 'All scores', m().short, h('div', { class: 'lst two', 'data-scroll': 'scores' }, ...order.map(([p, x]) => {
          const i = /** @type {any} */ (x);
          return h('div', { class: `vl ${tone(i.side ?? '')}` }, h('span', {}, i.team ? h('b', {}, `${i.team} `) : null, short(i.label)), btn('', busy ? null : () => typeValue(p), valueText(v.flat[p], i.kind), icon('pen')));
        })), h('div', { class: 'da' }, btn('go', close, 'CLOSE')));
      }
      case 'value': {
        const i = b.info;
        const title = [i.side?.toUpperCase(), i.team].filter(Boolean).join(' ');
        const save = (/** @type {any} */ n) => {
          ui.box = b.back?.only ? { ...b.back, only: b.back.only.filter((/** @type {string} */ p) => p !== b.path) } : b.back;
          if (ui.box?.only?.length === 0) ui.box = null;
          void adjust(b.path, n, 'Head referee set it in the review');
        };
        const back = () => open(b.back);
        const picks = i.kind === 'boolean' ? [['NO', false], ['YES', true]] : i.kind === 'choice' ? (i.choices ?? []).map((/** @type {string} */ c) => [c.toUpperCase(), c]) : (i.max ?? 99) <= 5 ? Array.from({ length: (i.max ?? 0) + 1 }, (_, n) => [String(n), n]) : null;
        if (picks) return ask(title || i.label, '', h('p', { style: 'font:600 26px var(--body)' }, i.label), h('div', { class: 'ln3' }, ...picks.map((/** @type {[string, any]} */ [w, n]) => btn(rv.view.flat[b.path] === n ? 'on' : '', () => save(n), w))), h('div', { class: 'da' }, btn('gh', back, 'CANCEL')));
        return numberBox({ title: title || i.label, says: i.label, pad: b.pad, max: i.max ?? 999, change: redraw, cancel: back, save });
      }
      default:
        return [];
    }
  };

  /** @param {any} b @param {any} cancel */
  const cardBox = (b, cancel) => {
    const match = m();
    const all = wholeAlliance(match);
    const picked = b.side && (all || b.team);
    const rule = b.typed ? b.text.trim() : b.rule;
    const col = (/** @type {any} */ s) => h('div', { class: `${tone(s.id)}${all && b.side === s.id ? ' on' : ''}` }, all ? h('div', { class: 'lab' }, sideName(match, s), s.allianceYellow ? cardMark('yellow') : null) : null, teams(membersOf(s), (t) => ({ on: b.side === s.id && (b.team === t), card: s.yellow.includes(t) ? 'yellow' : undefined }), (t) => { Object.assign(b, { side: s.id, team: t }); redraw(); }));
    const kind = (/** @type {string} */ k, /** @type {any} */ pic) => stays(`card ${k}`, btn(b.card === k ? 'on' : '', () => { b.card = k; redraw(); }, pic, k.toUpperCase()));
    const rules = crew().rules.filter((/** @type {any} */ r) => r.card);
    const known = rules.find((/** @type {any} */ r) => r.code === b.rule && !b.typed);
    const major = known?.cardNeedsMajor && !only() && b.side ? liveFouls().find((f) => f.side === b.side && f.kind === 'major') : null;
    const e = picked && b.card ? cardEffect(match, b.side, b.team, b.card, cards(), b.id) : null;
    const pic = !e ? null : b.card === 'warning' ? icon('talk') : e.second ? [cardMark('yellow'), h('span', { class: 'op' }, '+'), cardMark('yellow'), h('span', { class: 'op' }, '='), cardMark('red')] : cardMark(e.red ? 'red' : 'yellow');
    const lockd = !picked ? (all ? 'PICK THE ALLIANCE FIRST' : 'PICK THE TEAM FIRST') : !b.card ? 'PICK THE CARD FIRST' : !rule && !b.typed ? 'PICK THE RULE FIRST' : '';
    return [
      h('div', { class: 'dim' }),
      h(
        'section',
        { class: 'dlg cdl', role: 'dialog', 'aria-label': 'Give a card' },
        h('h2', {}, b.id ? 'Change a card' : 'Give a card', h('span', {}, match.short)),
        h('div', { class: `dt${all ? ' al2' : ''}` }, ...match.sides.map(col)),
        h('div', { class: 'dc' }, kind('warning', icon('talk')), kind('yellow', cardMark('yellow')), kind('red', cardMark('red'))),
        h('div', { class: 'ru', style: `grid-template-columns:auto repeat(${rules.length + 1},1fr)` }, h('span', { class: 'lab' }, 'RULE'), ...rules.map((/** @type {any} */ r) => stays(`rule ${r.code}`, btn(!b.typed && b.rule === r.code ? 'on' : '', () => { Object.assign(b, { rule: r.code, typed: false }); redraw(); }, r.code, r.label ? h('small', {}, r.label) : null))), btn(b.typed ? 'on' : '', () => { b.typed = true; redraw(); }, 'OTHER', h('small', {}, 'Type it'))),
        b.typed ? typed('Rule number', b.text, 60, (t) => { b.text = t; }) : null,
        known?.cardNeedsMajor && !only() && b.side ? h('div', { class: 'mf' }, h('span', {}, icon('flag'), 'THIS RULE IS ALSO A MAJOR FOUL'), major ? h('span', { class: 'en' }, icon('check'), `${major.clock ? `${major.clock} ` : ''}ENTERED`) : btn('en ad', () => { addFoul(b.side, 'major', b.team, b.rule); redraw(); }, icon('plus'), `ADD IT, +${match.points.major} ${other(b.side).toUpperCase()}`)) : null,
        h('div', { class: 'eq num' }, ...(e ? [...[pic].flat(), h('div', {}, h('div', { class: 'num' }, e.head), h('p', {}, e.says))] : [h('div', {}, h('p', {}, lockd ? `${lockd[0]}${lockd.slice(1).toLowerCase()}.` : ''))])),
        h('div', { class: 'da two2' }, cancel, lockd ? btn('lockd', null, icon('lock'), lockd) : stays(`give ${b.id} ${b.side} ${b.team} ${rule} ${e?.button}`, btn('go', saveCard, e?.button ?? ''))),
      ),
    ];
  };

  /** @param {any} b @param {any} cancel @param {(a: any, b: any) => any} two */
  const firstBox = (b, cancel, two) => {
    const at = (/** @type {string} */ s) => cards().find((c) => c.card === 'red' && c.side === s)?.clock ?? '';
    const record = crew().redFirst?.record;
    const ties = record === 'same';
    const name = (/** @type {string} */ id) => (id === 'same' ? 'SAME TIME' : sideName(m(), side(id)));
    return ask('Which red card came first?', m().short, h('div', { class: `fst${ties ? ' three' : ''}` }, ...m().sides.map((/** @type {any} */ s) => btn(`${tone(s.id)}${b.on === s.id ? ' on' : ''}`, () => { b.on = s.id; redraw(); }, cardMark('red'), h('b', {}, name(s.id)), h('small', {}, [at(s.id), 'LOSES'].filter(Boolean).join(', ')))), ties ? btn(`gh${b.on === 'same' ? ' on' : ''}`, () => { b.on = 'same'; redraw(); }, h('span', { class: 'cc' }, cardMark('red'), cardMark('red')), h('b', {}, 'SAME TIME'), h('small', {}, 'TIE, PLAY AGAIN')) : null), h('div', { class: `mf rec${b.on === record ? ' same' : ''}` }, h('span', {}, icon(b.on === record ? 'check' : 'warn'), `THE RECORD SAYS ${name(record)}${ties ? '' : ' FIRST'}${at(ties ? 'red' : record) ? `, ${at(ties ? 'red' : record)}` : ''}`)), two(cancel, btn('go', busy ? null : () => { const body = { matchKey: key(), first: b.on }; close(); withPin('SAVE', '/api/card/red-first', body, () => void act('first', '/api/card/red-first', body)); }, b.on === 'same' ? 'TIE, PLAY AGAIN' : `${name(b.on)} LOSES`)));
  };

  /** @param {any} b @param {any} cancel @param {(a: any, b: any) => any} two */
  const replayBox = (b, cancel, two) => {
    const cause = REPLAY[b.why]?.[0];
    const list = cards();
    const open1 = cause === 'arenaFault' ? list.find((c) => b.cards[c.cardId] === undefined) : null;
    const missing = !cause ? 'PICK A REASON FIRST' : open1 ? 'ANSWER THE CARD FIRST' : '';
    return ask(`Replay ${m().short}?`, 'Starts again from zero', whys(REPLAY.map(([, x, y]) => [x, y]), b.why, (i) => { b.why = i; redraw(); }), cause === 'other' ? typed('Why it is played again', b.text, 200, (t) => { b.text = t; }) : null, ...(cause === 'arenaFault' ? list.map((c) => h('div', { class: 'kp' }, h('span', {}, c.card === 'warning' ? icon('talk') : cardMark(c.card), c.team ?? sideName(m(), side(c.side))), h('b', {}, 'DID THE FAULT CAUSE THIS CARD?'), btn(b.cards[c.cardId] === false ? 'on' : '', () => { b.cards[c.cardId] = false; redraw(); }, 'NO, KEEP IT'), btn(b.cards[c.cardId] === true ? 'on' : '', () => { b.cards[c.cardId] = true; redraw(); }, 'YES, TAKE BACK'))) : []), two(cancel, missing ? btn('lockd', null, icon('lock'), missing) : btn('go', busy ? null : () => {
      if (cause === 'other' && b.text.trim().length < 3) return;
      void act('replay', '/api/match/replay', { matchKey: key(), cause, ...(cause === 'other' ? { text: b.text.trim() } : {}), cards: cause === 'arenaFault' ? b.cards : {} }, () => { ui.box = null; });
    }, icon('redo'), `REPLAY ${m().short}`)));
  };

  const view = () => {
    const c = crew();
    const p = headPage(c);
    const now = p === 'idle' ? null : clock();
    const refused = calls.refused[0];
    const st = p === 'match' && (offline || m().state === 'aborted');
    return {
      name: `${p}|${key()}|${m()?.state === 'aborted'}`,
      box: ui.box ? `${ui.box.kind}${ui.box.id ?? ''}` : '',
      cls: p === 'match' ? `${st ? 'al' : ''}${offline ? ' old' : ''}` : '',
      key: [{ ...c, head: null, people: c?.people.map((/** @type {any} */ x) => ({ ...x, waitingSec: x.vote === 'waiting' ? x.waitingSec : 0 })) }, rv?.view && p === 'review' ? [rv.view.flat, rv.view.differences, rv.view.lostUnset, rv.view.sentFinal, rv.view.lost, rv.stations.map((/** @type {any} */ s) => [s.stationId, s.lastSeenMsAgo === null || s.lastSeenMsAgo > LOST_MS])] : null, crewPage?.fields?.map((/** @type {any} */ f) => [f.now, f.next, f.rotation, f.closed]), offline, busy, taps, pubOf()?.state, pubOf()?.goalFirst, ui, calls.calls.map((x) => [x.body, x.sentAt === undefined]), calls.disk, full, refused, now?.periodId, now?.phase, Boolean(o.season()?.pack)],
      body: () => [
        ...(p === 'idle' ? idlePage() : p === 'match' ? matchPage() : p === 'review' ? reviewPage() : p === 'replay' ? [top(), h('section', { class: 'said nt' }, icon('redo'), h('div', { class: 'num' }, 'REPLAY'), h('p', {}, `${m().short} starts again from zero.`)), foot([], [locked('WAIT', 'FOR THE FIELD')])] : donePage(p)),
        refused ? toast({ bad: true, text: `Not saved: ${refused.call.says}. ${refused.says}`, close: () => calls.read() }) : ui.line ? toast({ ...ui.line, close: () => { ui.line = null; redraw(); } }) : null,
        ...boxOf(),
        ui.box && (m()?.state === 'running' || pubOf()?.state === 'running') ? stopBtn(true) : null,
      ],
    };
  };

  const page = mountStage(app, view);
  let asking = false;
  const beat = async () => {
    // Each total that goes out asks again by itself. An answer in between would show the same taps twice.
    if (asking || counting) return;
    asking = true;
    try {
      await poll();
    } finally {
      asking = false;
    }
  };
  const timer = setInterval(() => void beat(), 1000);
  void beat();
  return {
    draw: page.draw,
    stop() {
      clearInterval(timer);
      page.stop();
    },
  };
}
