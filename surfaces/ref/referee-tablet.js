// @ts-check
/**
 * The tablet of one referee: their own fouls for either side, the climb boxes
 * of a NEAR place, and after the match READY or TALK FIRST. The place on it
 * follows the rotation: it says where this person stands now, and where next.
 * Nothing here decides a score; the core checks every call again.
 */

import { get, post } from '../shared/act.js';
import { DISK_NOTE, PAGE_MS, ask, band, bar, btn, climbs, clockOf, draftRule, enterBtn, foot, foulBox, foulRow, h, holds, icon, inAuto, kindWord, live, locked, mountStage, named, newPress, note, other, periodStart, plate, pointsWord, repeats, scrollList, sends, some, stays, strip, tabs, teams, toast, tone, waits } from '../shared/crew-parts.js';
import { tabletNow, tabletState } from '../shared/tablet.js';
import { robotPaths } from '../score/entry.js';
import { callId, unsent, unsure, withCalls, withTaps } from './calls.js';

/** AUTO climbs can still be tapped this long after TELEOP began. */
export const AUTO_LATE_SEC = 5;

/**
 * Which page a referee sees.
 * @param {any} v RefereeView @returns {'place' | 'match' | 'replay' | 'thumbs' | 'ready' | 'talk' | 'talked' | 'without' | 'sent'}
 */
export function refereePage(v) {
  const m = v.match;
  if (!m || !v.you) return 'place';
  if (m.state === 'running') return 'match';
  if (m.state === 'aborted' && !m.stopped?.decided) return 'match';
  if (m.stopped?.decided === 'replay' || m.state === 'replayPending') return 'replay';
  if (m.state !== 'scoring' && m.state !== 'underReview') return 'place';
  // A practice match asks for no thumb.
  if (m.level === 'practice') return 'match';
  if (v.submit === 'submitted') return 'sent';
  if (v.vote === 'waiting') return 'thumbs';
  return v.vote;
}

/** Where this tablet goes next, in words. @param {any} next */
export function nextWords(next) {
  if (!next) return null;
  return { near: next.inMatches <= 1, label: next.label, says: next.inMatches <= 1 ? 'NEXT MATCH' : `AFTER ${next.inMatches} MATCHES` };
}

/** The side a place belongs to, for its color. @param {any} place */
const placeTone = (place) => tone(place?.sides?.[0] ?? (/^(RED|BLUE)\b/.exec(place?.label ?? '')?.[1] ?? '').toLowerCase());

/**
 * @param {HTMLElement} app
 * @param {{ first: any, season: () => any, entry: import('../score/entry.js').Entry, calls: import('./calls.js').Calls, lost: () => void, signIn: () => void }} o `lost`: the sign-in is over. `signIn`: another person takes this tablet.
 */
export function startReferee(app, o) {
  /** @type {any} */
  let v = o.first;
  /** The count in `v` is from before every tap that still waits. */
  let sure = false;
  let offline = false;
  let busy = false;
  const ui = {
    /** @type {Record<string, string | null>} */
    pick: { red: null, blue: null },
    /** @type {string | null} */
    tab: null,
    tabFor: '',
    /** @type {{ kind: 'foul', id: string | null, version: number, draft: import('../shared/crew-parts.js').FoulDraft } | { kind: 'climb', side: string } | { kind: 'unseen' } | null} */
    box: null,
    below: 0,
    /** @type {{ bad: boolean, text: string } | null} */
    line: null,
    match: '',
    /** @type {{ side: string, kind: 'minor' | 'major' } | null} Count only: what UNDO takes back. */
    lastTap: null,
    /** The calls are open again after the head referee sent the match to the desk. */
    late: false,
  };
  const { entry, calls } = o;

  const run = () => (v.match ? { startedAt: v.match.startedAt, state: v.match.state, stoppedAt: v.match.stopped?.at ?? null } : null);
  /** The feed knows a start, an end, or a stop before the next answer does. */
  const clock = () => {
    const r = run();
    const pub = r && tabletState()?.matches?.byKey?.[v.match.matchKey];
    return clockOf(o.season(), r && pub?.state === 'running' ? { ...r, state: 'running', startedAt: pub.startedAt } : r, tabletNow());
  };
  const matchClock = () => Math.round(clock().elapsed * 10) / 10;
  const key = () => v.match?.matchKey ?? '';
  const fouls = () => withCalls(v.fouls, calls.calls, key());
  const counts = () => withTaps(v.count ?? {}, calls.calls, key());
  const side = (/** @type {string} */ id) => v.match.sides.find((/** @type {any} */ s) => s.id === id);
  const only = () => v.foulRecord === 'countOnly';
  const own = () => /** @type {string[]} */ (v.you?.boxes?.length ? v.you.sides : []);
  const ruleOf = (/** @type {string | null} */ code) => (code === null ? null : { code, label: v.rules.find((/** @type {any} */ r) => r.code === code)?.label ?? '' });
  const words = (/** @type {any} */ f) => `${v.match.short} ${f.side.toUpperCase()} ${f.team ?? 'no team'} ${kindWord(f.kind)}`;

  // ---- the core

  const poll = async () => {
    const from = Date.now();
    const r = await get('/api/referee/context');
    if (r.status === 401 || r.status === 403) return o.lost();
    offline = r.status === 0 || r.status >= 500;
    if (r.ok) {
      const same = r.foulRecord === 'countOnly' && only() && r.match?.matchKey === key() && r.match?.startedAt === v.match?.startedAt;
      // The number from before those taps stays, so none of them shows twice.
      if (sure && same && unsure(calls.calls, from)) r.count = v.count;
      else {
        sure = !unsure(calls.calls, from);
        calls.settle(from);
      }
      v = r;
      entry.use(v.you?.boxes?.length ? (v.you.stationId ?? v.you.placeId) : null);
      if (key() !== ui.match) {
        Object.assign(ui, { match: key(), pick: { red: null, blue: null }, box: null, tab: null, lastTap: null, late: false });
      }
      if (entry.station) await entry.refresh();
      void calls.flush();
    }
    page.draw();
  };

  // ---- calls

  /** @param {string} sideId @param {'minor' | 'major'} kind @param {string | null} team @param {string | null} rule */
  const addFoul = (sideId, kind, team, rule) => {
    const c = clock();
    const f = { side: sideId, kind, team };
    calls.add('/api/foul/add', { foulId: callId('f'), matchKey: key(), startedAt: v.match.startedAt, ...f, rule, matchClock: v.match.state === 'running' ? matchClock() : null }, words(f), {
      points: v.match.points[kind], to: other(sideId), rule: ruleOf(rule), place: v.you.label, clock: v.match.state === 'running' ? c.text : null, auto: inAuto(o.season(), c),
    });
    ui.pick[sideId] = null;
  };
  /** @param {string} sideId @param {string} kind @param {number} by */
  const tap = (sideId, kind, by) => calls.add('/api/foul/count', { tap: callId('t'), matchKey: key(), startedAt: v.match.startedAt, side: sideId, kind, by }, `${v.match.short} ${sideId.toUpperCase()} ${kindWord(kind)}, ${by > 0 ? 'one more' : 'one less'}`);
  /** @param {any} f @param {boolean} removed */
  const remove = (f, removed) => {
    calls.add('/api/foul/remove', { foulId: f.foulId, matchKey: key(), version: f.version, removed }, `${words(f)}, ${removed ? 'removed' : 'put back'}`);
  };
  /** @param {any} f */
  const openFoul = (f) => {
    const known = f?.rule && v.rules.some((/** @type {any} */ r) => r.code === f.rule.code);
    ui.box = { kind: 'foul', id: f?.foulId ?? null, version: f?.version ?? 0, draft: { side: f?.side ?? '', team: f?.team ?? null, kind: f?.kind ?? '', rule: known ? f.rule.code : null, typed: Boolean(f?.rule) && !known, text: f?.rule && !known ? f.rule.code : '' } };
    page.draw();
  };
  const saveFoul = () => {
    const b = ui.box;
    if (b?.kind !== 'foul') return;
    const d = b.draft;
    const rule = draftRule(d);
    if (d.typed && !rule) return;
    const kind = /** @type {'minor' | 'major'} */ (d.kind);
    if (b.id === null) addFoul(d.side, kind, d.team, rule);
    else {
      const f = { side: d.side, kind, team: d.team };
      calls.add('/api/foul/change', { foulId: b.id, matchKey: key(), version: b.version, ...f, rule }, `${words(f)}, changed`, { points: v.match.points[kind], to: other(d.side), rule: ruleOf(rule) });
    }
    ui.box = null;
    page.draw();
  };

  // ---- climbs

  /** @param {string} s */
  const levels = (s) => {
    const paths = entry.match(key())?.paths ?? {};
    const at = entry.values(key());
    const late = entry.waiting(key());
    const auto = robotPaths(paths, s, 'autoTower');
    const tele = robotPaths(paths, s, 'towerLevel');
    return side(s).teams.map((/** @type {string} */ team, /** @type {number} */ i) => ({ team, auto: at[auto[i] ?? ''] === true ? 1 : 0, tele: Number(at[tele[i] ?? ''] ?? 0), autoPath: auto[i], telePath: tele[i], autoWait: offline && late.includes(auto[i] ?? ''), teleWait: offline && late.includes(tele[i] ?? '') }));
  };
  /** @param {string} s @param {boolean} auto */
  const climbRow = (s, auto) => {
    const rows = levels(s);
    const max = v.limits?.autoTower;
    return climbs({
      side: s,
      teams: rows.map((/** @type {any} */ r) => ({ team: r.team, level: auto ? r.auto : r.tele, wait: auto ? r.autoWait : r.teleWait })),
      cap: auto ? 1 : 3,
      full: auto && max !== undefined && rows.filter((/** @type {any} */ r) => r.auto).length >= max,
      // The boxes are there once the core has named them.
      off: !rows[0]?.telePath,
      what: auto ? 'auto' : 'teleop',
      pick: (i, n) => {
        const r = rows[i];
        entry.set(key(), auto ? { [r.autoPath]: n === 1 } : { [r.telePath]: n });
      },
    });
  };

  // ---- READY and TALK FIRST

  /** @param {'ready' | 'talk' | 'waiting'} vote */
  const answer = async (vote) => {
    if (busy) return;
    busy = true;
    ui.box = null;
    page.draw();
    const say = (/** @type {string} */ text) => { ui.line = { bad: true, text }; };
    try {
      if (vote !== 'waiting' && entry.station) {
        // Another tablet may have them already: an answer now would say that nobody climbed.
        if (!entry.match(key())) return say('The climbs are not on this tablet yet. Wait a moment, then press it again.');
        const fill = Object.fromEntries(own().flatMap((s) => levels(s)).flatMap((/** @type {any} */ r) => [...(r.autoPath ? [[r.autoPath, false]] : []), ...(r.telePath ? [[r.telePath, 0]] : [])]));
        if (!(await entry.final(key(), fill))) return say(entry.held.length ? `The climbs were not taken. ${[entry.held.at(-1)?.says, ...(entry.held.at(-1)?.problems ?? [])].join(' ')}` : 'The climbs are not sent yet. Press it again when the link is back.');
      }
      if (!(await calls.flush())) return say(calls.disk ? 'The desk cannot save now: its disk is full or has a fault. Tell the desk, and press it again when it can save.' : 'Some calls are not sent yet. Press it again when the link is back.');
      const mine = fouls().filter((f) => !f.removed).length;
      const taps = Object.values(counts()).reduce((n, c) => n + c.minor + c.major, 0);
      const r = await post('/api/referee/vote', { matchKey: key(), startedAt: v.match.startedAt, vote, calls: only() ? taps : mine });
      if (!r.ok) return say(r.says ?? 'That did not work.');
      v = { ...v, vote };
      ui.line = null;
      ui.late = false;
    } finally {
      busy = false;
      page.draw();
      void poll();
    }
  };

  // ---- pages

  const next = () => {
    const n = nextWords(v.next);
    if (!n) return null;
    return h('span', { class: `nxt ${placeTone(v.next)}${n.near ? ' near' : ''}` }, icon('send'), n.near ? 'NEXT' : `IN ${v.next.inMatches}`, h('b', {}, n.label));
  };
  const nextPlate = () => {
    const n = nextWords(v.next);
    return n ? h('div', { class: `mv ${placeTone(v.next)}${n.near ? '' : ' far'}` }, icon('send'), `${n.says}: YOU STAND AT`, h('b', {}, n.label)) : null;
  };
  /** @param {any[]} right @param {import('../shared/crew-parts.js').Trouble} [st] */
  const top = (right, st = offline ? 'link' : '') => bar({ who: v.you?.label ?? 'REFEREE', tone: placeTone(v.you), match: v.match && v.match.state !== 'posted' ? v.match.short : '', right, st });
  const saved = () => {
    const n = unsent(calls.calls).length + (entry.station ? entry.waiting(key()).length : 0);
    if (offline) return note('clock', n ? 'SAVED ON THIS TABLET' : 'NO LINK', 'bad');
    if (n && (calls.disk || entry.disk)) return note('warn', DISK_NOTE, 'bad');
    return n ? note('clock', 'SENDING', 'bad') : note('check', 'SAVED');
  };
  const notSent = () => unsent(calls.calls).length + (entry.station ? entry.waiting(key()).length : 0);

  const placePage = () => [
    top([]),
    h(
      'section',
      { class: `here ${placeTone(v.you)}${v.you ? '' : ' wait1'}` },
      v.you ? h('div', { class: 'lab' }, 'YOU STAND AT') : null,
      v.you ? h('div', { class: 'num big' }, v.you.label) : h('div', { class: 'num', style: 'font-size:72px' }, 'NO PLACE NOW'),
      v.you ? null : h('p', { style: 'font-size:28px' }, v.next ? 'You sit out this match.' : 'Ask the head referee for a place.'),
      v.you && v.match && v.match.state !== 'posted' ? h('div', { class: 'tm' }, ...v.match.sides.filter((/** @type {any} */ s) => !v.you.sides.length || v.you.sides.includes(s.id)).flatMap((/** @type {any} */ s) => [...s.teams.map((/** @type {string} */ t) => h('b', {}, t)), ...(s.sitsOut ?? []).map((/** @type {string} */ t) => h('b', { class: 'sit' }, t, h('small', {}, 'SITS OUT')))])) : null,
      v.you?.boxes?.length ? h('div', { class: 'lab' }, 'YOU ALSO SCORE THE CLIMBS') : null,
      nextPlate(),
    ),
    foot([saved()], [btn('ghost', () => o.signIn(), 'SIGN IN AGAIN'), locked('WAIT', 'FOR THE MATCH')]),
  ];

  const matchPage = () => {
    const c = clock();
    const over = v.match.state !== 'running';
    const stopped = v.match.state === 'aborted';
    const st = offline ? 'link' : stopped ? 'stop' : '';
    const opens = inAuto(o.season(), c, AUTO_LATE_SEC);
    const phase = opens ? 'auto' : 'teleop';
    if (ui.tabFor !== phase) Object.assign(ui, { tabFor: phase, tab: null });
    const auto = (ui.tab ?? phase) === 'auto';
    const late = auto && !inAuto(o.season(), c) && opens;
    const boxes = own();
    const max = v.limits?.autoTower;
    const n = auto && boxes[0] ? levels(boxes[0]).filter((/** @type {any} */ r) => r.auto).length : 0;
    const until = () => Math.max(0, Math.ceil(periodStart(o.season(), (p) => p.robotPhase === 'teleop') + AUTO_LATE_SEC - clock().elapsed));
    const list = fouls().filter((f) => !f.removed);
    const last = list[0];
    const half = (/** @type {any} */ s) => {
      const word = `FOUL BY ${s.id.toUpperCase()}`;
      const flag = (/** @type {'minor' | 'major'} */ kind, /** @type {number | null} */ count) => stays(`${s.id} ${kind}`, enterBtn(kind === 'major' ? 'maj' : '', () => {
        if (!newPress(`${s.id} ${kind}`)) return;
        if (count === null) addFoul(s.id, kind, ui.pick[s.id] ?? null, null);
        else {
          tap(s.id, kind, 1);
          ui.lastTap = { side: s.id, kind };
        }
        page.draw();
      }, icon('flag'), kind.toUpperCase(), count === null ? null : h('b', { class: 'num' }, String(count))));
      if (only()) return h('section', { class: `fh ${tone(s.id)}` }, h('div', { class: 'lab' }, `${word}, MY COUNT`), h('div', { class: 'fl' }, flag('minor', counts()[s.id]?.minor ?? 0), flag('major', counts()[s.id]?.major ?? 0)));
      return h('section', { class: `fh ${tone(s.id)}` }, h('div', { class: 'lab' }, word), teams(s.teams, (t) => ({ on: ui.pick[s.id] === t }), (t) => {
        ui.pick[s.id] = ui.pick[s.id] === t ? null : t;
        page.draw();
      }), h('div', { class: 'fl' }, flag('minor', null), flag('major', null)));
    };
    const { lastTap } = ui;
    return [
      top([next(), ...(boxes.length ? [tabs([['auto', 'AUTO'], ['teleop', 'TELEOP']], auto ? 'auto' : 'teleop', (id) => { ui.tab = id; page.draw(); })] : [])], st),
      band(st, notSent() ? `${notSent()} NOT SENT` : 'FOULS KEPT HERE'),
      plate({ y: st ? 105 : 122, w: 230, h: 92, size: 50, clock, st, bar: o.season() }),
      strip(h('b', { class: 'num' }, boxes.length ? `${auto ? 'AUTO' : 'TELEOP'} CLIMB` : 'FOULS'), auto && boxes.length && max !== undefined ? h('b', { class: 'num' }, `${n} OF ${max}`, late ? live(() => `, CLOSES IN ${until()}`) : '') : null),
      ...boxes.map((s) => climbRow(s, auto)),
      ...v.match.sides.map(half),
      only()
        ? lastRow(lastTap && { ...lastTap, team: undefined, points: v.match.points[lastTap.kind], to: other(lastTap.side) }, null, () => {
          if (!lastTap) return;
          tap(lastTap.side, lastTap.kind, -1);
          ui.lastTap = null;
          page.draw();
        })
        : lastRow(last ?? null, () => openFoul(last), () => { undoneAt = performance.now(); remove(last, true); page.draw(); }),
      foot([saved()], [stopped ? btn('locked slim', null, icon('clock'), 'WAIT FOR HEAD REFEREE') : over ? locked(v.match.level === 'practice' ? 'PRACTICE' : 'WAIT') : locked('DONE', offline ? 'NEEDS LINK' : 'AFTER MATCH')]),
    ];
  };

  /** When a foul was last taken back: the UNDO of the one before it lies in the same place. */
  let undoneAt = -Infinity;
  /** The last call, with its rule and UNDO. @param {any} f @param {(() => void) | null} rule @param {() => void} undo */
  const lastRow = (f, rule, undo) => f
    ? h('section', { class: `last ${tone(f.side)}` }, h('span', { class: 's' }, f.side.toUpperCase()), f.team === undefined ? null : h('span', {}, f.team ?? 'No team'), h('span', {}, kindWord(f.kind)), h('span', { class: 'to' }, pointsWord(f)), f.wait && offline ? waits('NOT SENT') : null, only() ? null : h('span', { class: 'mine' }, 'MY FOULS ', h('b', { class: 'num' }, String(fouls().filter((x) => !x.removed).length))), rule ? btn('add sp', rule, f.rule ? f.rule.code : '+ RULE') : h('span', { class: 'sp' }), holds(btn('dk', undo, icon('undo'), 'UNDO'), undoneAt + PAGE_MS))
    : h('section', { class: 'last' }, h('span', {}, only() ? 'Tap to count a foul.' : 'No fouls from you yet.'));

  /** @param {string} s */
  const climbLine = (s) => h('div', { class: `cl ${tone(s)}${side(s).teams.length > 3 ? ' n4' : ''}` }, h('span', { class: 'ci' }, icon('climb')), ...levels(s).map((/** @type {any} */ r) => h('div', {}, h('b', { class: 'num' }, r.team), h('span', {}, 'AUTO'), h('i', { class: r.auto ? '' : 'no' }, r.auto ? 'L1' : '-'), h('span', {}, 'TELEOP'), h('i', { class: r.tele ? '' : 'no' }, r.tele ? `L${r.tele}` : '-'))), btn('', () => { ui.box = { kind: 'climb', side: s }; page.draw(); }, icon('pen'), 'CHANGE'));

  const thumbsPage = () => {
    const stopped = v.match.stopped;
    const list = only() ? [] : fouls();
    const rows = list.map((f) => foulRow(f, { mine: true, change: () => openFoul(f), undo: () => { remove(f, false); page.draw(); } }));
    const box = scrollList('mine', 'mlist', rows.length ? rows : [h('div', { class: 'r' }, h('span', { style: 'grid-column:1/-1' }, only() ? 'Look at your count before you press READY.' : 'You called no fouls.'))], (n) => {
      if (n === ui.below) return;
      ui.below = n;
      page.draw();
    });
    const c = counts();
    const go = (/** @type {'ready' | 'talk'} */ vote) => {
      if (vote === 'ready' && ui.below > 0) {
        ui.box = { kind: 'unseen' };
        page.draw();
      } else void answer(vote);
    };
    return [
      top([next(), stopped ? h('span', { class: 'tag' }, 'SCORED AS PLAYED') : h('span', { class: 'lab per' }, 'MY CALLS')]),
      plate({ y: 122, w: 230, h: 92, size: stopped ? 46 : 54, clock, st: offline ? 'link' : stopped ? 'stop' : '', per: stopped ? 'STOPPED' : '' }),
      ui.below > 0 ? btn('mo5', () => box.more(), icon('dnar'), `${ui.below} MORE`) : null,
      h(
        'section',
        { class: 'my' },
        only()
          ? h('section', { class: 'tl2', style: 'position:static;height:auto;flex:none' }, ...v.match.sides.map((/** @type {any} */ s) => h('div', { class: tone(s.id) }, h('h2', { class: 'num' }, h('span', {}, `FOULS BY ${s.id.toUpperCase()}`)), ...['minor', 'major'].map((k) => h('div', { class: 'k4' }, h('span', { class: 'lab' }, k.toUpperCase()), repeats(named('One less', btn('gh', () => { tap(s.id, k, -1); page.draw(); }, icon('minus'))), `${s.id} ${k} -1`), h('b', { class: 'num' }, String(c[s.id]?.[/** @type {'minor'} */ (k)] ?? 0)), repeats(named('One more', btn('act', () => { tap(s.id, k, 1); page.draw(); }, icon('plus'))), `${s.id} ${k} +1`))))))
          : box.el,
        ...own().map(climbLine),
        v.submit === 'submitted' ? h('div', { class: 'th one' }, h('p', {}, 'The desk has this score. A change takes it back.'), btn('gh', () => { ui.late = false; page.draw(); }, icon('back'), 'GO BACK')) : h('div', { class: `th${list.length > 2 || own().length > 1 ? ' lo' : ''}` }, sends(stays('ready', btn('upb', busy ? null : () => go('ready'), icon('up'), busy ? 'SENDING' : 'READY'))), sends(stays('talk', btn('dnb', busy ? null : () => go('talk'), icon('down'), 'TALK FIRST')))),
      ),
      foot([saved()], only() ? [] : [btn('ghost', () => openFoul(null), icon('plus'), 'ADD FOUL')]),
    ];
  };

  /** The page now: with CHANGE MY CALLS the calls stay open until the next answer. */
  const pageNow = () => {
    const p = refereePage(v);
    return ui.late && !['place', 'match', 'replay'].includes(p) ? 'thumbs' : p;
  };

  const saidPage = () => {
    const p = refereePage(v);
    const mine = only() ? null : fouls().filter((f) => !f.removed).length;
    const done = [mine === null ? note('check', 'COUNT') : note('check', some(mine, 'foul').toUpperCase()), ...(own().length ? [note('check', 'CLIMB')] : [])];
    const change = btn('ghost', busy ? null : () => void answer('waiting'), icon('pen'), 'CHANGE MY CALLS');
    const now = sends(stays('ready now', btn('upb slot', busy ? null : () => void answer('ready'), icon('up'), 'READY NOW')));
    /** @type {Record<string, [string, import('../shared/crew-icons.js').CrewIcon, string, string, any[], any[]]>} */
    const say = {
      ready: ['', 'up', 'READY', 'Sent to the head referee.', done, [change, h('span', { class: 'slot' })]],
      talk: ['dn', 'down', 'TALK FIRST', 'Go to the head referee.', done, [change, now]],
      talked: ['', 'talk', 'YOU TALKED', 'The head referee has your calls.', done, [change, h('span', { class: 'slot' })]],
      without: ['nt', 'clock', 'WENT ON WITHOUT YOU', 'The head referee has what you sent.', done, [change, now]],
      sent: ['', 'check', 'WITH THE DESK', 'The head referee sent this match to the desk.', done, [btn('ghost', () => { ui.late = true; page.draw(); }, icon('pen'), 'CHANGE MY CALLS'), locked('WAIT', 'FOR THE NEXT MATCH')]],
      replay: ['nt', 'redo', 'REPLAY', `${v.match?.short} starts again from zero. The head referee decides about cards.`, [note('check', 'CLEARED')], [btn('locked', null, icon('clock'), 'WAIT FOR THE FIELD')]],
    };
    const [cls, pic, big, text, left, right] = say[p] ?? /** @type {any} */ (say.sent);
    return [top([]), h('section', { class: `said ${cls}${nextWords(v.next)?.near ? ' sent' : ''}` }, icon(pic), h('div', { class: 'num' }, big), h('p', {}, text), p === 'replay' ? null : nextPlate()), foot(offline ? [saved()] : left, right)];
  };

  const boxOf = () => {
    const b = ui.box;
    if (!b) return [];
    const close = () => {
      ui.box = null;
      page.draw();
    };
    if (b.kind === 'unseen') {
      return ask(`${some(ui.below, 'call')} not seen`, '', h('div', { class: 'da half2' }, btn('gh', () => { close(); app.querySelector?.('.mlist')?.scrollBy({ top: 240, behavior: 'smooth' }); }, icon('dnar'), 'SEE THEM'), sends(stays('ready anyway', btn('upb', () => void answer('ready'), icon('up'), 'READY ANYWAY')))));
    }
    if (b.kind === 'climb') return ask('Change the climbs', b.side.toUpperCase(), h('div', { class: 'cbx' }, h('span', { class: 'lab' }, 'AUTO'), climbRow(b.side, true), h('span', { class: 'lab' }, 'TELEOP'), climbRow(b.side, false)), h('div', { class: 'da' }, stays(`climbs done ${b.side}`, btn('go', close, 'DONE'))));
    return foulBox({
      title: b.id === null ? 'Add a foul' : 'Change a foul',
      says: v.match.short,
      draft: b.draft,
      sides: v.match.sides,
      points: v.match.points,
      rules: v.rules,
      change: () => page.draw(),
      cancel: close,
      remove: b.id === null ? null : () => { remove({ foulId: b.id, version: b.version, ...b.draft }, true); close(); },
      save: saveFoul,
    });
  };

  const view = () => {
    const p = pageNow();
    const c = clock();
    const st = p === 'match' && (offline || v.match.state === 'aborted');
    const refused = calls.refused[0];
    const cls = p === 'match' ? `rfe ${st ? 'al ' : ''}${only() ? 'tally ' : ''}${own().length ? '' : 'nob '}${placeTone(v.you)}` : placeTone(v.you);
    return {
      name: `${p}|${key()}`,
      box: ui.box ? `${ui.box.kind}` : '',
      cls,
      key: [{ ...v, now: '' }, offline, busy, ui, calls.calls.map((x) => [x.body, x.sentAt === undefined]), calls.disk, entry.disk, refused, entry.values(key()), entry.waiting(key()), Boolean(entry.match(key())), c.periodId, c.phase, inAuto(o.season(), c, AUTO_LATE_SEC), Boolean(o.season()?.pack)],
      body: () => [
        ...(p === 'place' ? placePage() : p === 'match' ? matchPage() : p === 'thumbs' ? thumbsPage() : saidPage()),
        refused ? toast({ bad: true, text: `Not saved: ${refused.call.says}. ${refused.says}`, close: () => calls.read() }) : ui.line ? toast({ ...ui.line, close: () => { ui.line = null; page.draw(); } }) : null,
        ...boxOf(),
      ],
    };
  };

  const page = mountStage(app, view);
  let asking = false;
  const beat = async () => {
    if (asking) return;
    asking = true;
    try {
      await poll();
    } finally {
      asking = false;
    }
  };
  const timers = [setInterval(() => void beat(), 1000), setInterval(() => void entry.here(), 5000)];
  void beat();
  return {
    draw: page.draw,
    poll: beat,
    stop() {
      timers.forEach(clearInterval);
      page.stop();
    },
  };
}
