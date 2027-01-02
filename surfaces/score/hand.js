// @ts-check
/**
 * The scorer tablet for a season counted by hand: FRC FUEL with the HUB that
 * is on, and FTC tips, CELL, GARDEN, PARK, and the shared FLOWERS. Every tap
 * is saved on the tablet first and sent by entry.js. Which values a tablet has
 * comes from its station, so the same page serves a crew and a tablet for each
 * side. A season without a layout here keeps scorer.js.
 */

import { post, signInForm } from '../shared/act.js';
import { DISK_NOTE, ask, bar, btn, climbs, clockOf, crewLook, enterBtn, foot, h, icon, inAuto, live, locked, mountStage, named, note, numberBox, plate, repeats, sends, some, stays, strip, tabs, toast, tone } from '../shared/crew-parts.js';
import { followSeason, restartOnError } from '../shared/client.js';
import { goalAt } from '../shared/goal-shifts.js';
import { matchShort, matchTitle } from '../shared/model.js';
import { onTabletState, tabletLive, tabletNow, tabletState } from '../shared/tablet.js';
import { newestRun } from './drafts.js';
import { READING_SAYS, load, robotPaths, save, startEntry } from './entry.js';

const KNOWN = ['autoFuel', 'teleopFuel', 'autoTower', 'towerLevel', 'autoLeave', 'autoPark', 'autoTips', 'teleopTips', 'cellElements', 'gardenElements', 'teleopPark', 'flowerOwner', 'flowerElements', 'flowerBottomNectar'];

/** What a scorer tablet lays out, from its values. `kind` null: values this page has no drawing for. @param {Record<string, any>} paths */
export function layoutOf(paths) {
  const ids = Object.keys(paths).map((p) => p.split('.'));
  const fields = new Set(ids.map((p) => (p[0] === 'r' ? p[3] : p[0] === 's' ? p[2] : p[1]) ?? ''));
  const has = (/** @type {string} */ f) => fields.has(f);
  const sides = new Set(ids.flatMap((p) => (p[0] === 'f' ? [] : [p[1] ?? ''])));
  const fits = sides.size < 2 && [...fields].every((f) => KNOWN.includes(f));
  return { kind: !fits ? null : has('teleopFuel') ? 'fuel' : has('teleopTips') ? 'tips' : has('flowerElements') && !sides.size ? 'flowers' : null, side: [...sides][0] ?? null, climbs: has('towerLevel'), flowers: has('flowerElements') };
}

/** The four FLOWERS where the FTC manual draws them, seen from the audience with red on the left. */
const SPOTS = [['FAR SIDE', 33, 4], ['BLUE SIDE', 96, 34], ['RED SIDE', 4, 66], ['AUDIENCE SIDE', 67, 96]];
const FTC_BOXES = [['teleopTips', 'TELEOP TIPS'], ['cellElements', 'LEFT IN CELL'], ['gardenElements', 'GARDEN']];

/**
 * Whether this scorer's answer about the HUBs goes out again: it was made in this run, and the core had none when it was
 * asked just now. The public state alone may be older than another person's answer.
 * @param {{ run: string, first: string | null }} mem @param {string} run @param {any} m the match in the newest context @param {any} record
 */
export const sayAgain = (mem, run, m, record) => mem.first !== null && mem.run === run && m.state === 'running' && !m.goalFirst && !record?.goalFirst;

export function startHand() {
  restartOnError();
  const app = crewLook();
  const params = new URLSearchParams(location.search);
  /** @type {any} */
  let season = { pack: null, profile: null };
  let seasonRead = false;
  /** The state, once this page also knows the periods of the season: before that a tap in AUTO would count as TELEOP. */
  const known = () => {
    const state = tabletState();
    return state && (seasonRead || !state.event?.seasonPackId) ? state : null;
  };
  /** @type {ReturnType<typeof mountStage> | null} */
  let page = null;
  const redraw = () => page?.draw();
  const entry = startEntry({ pub: known, titleOf: (m) => matchTitle({ ...m, scheduledStart: '' }), changed: redraw });
  entry.use(params.get('station') ?? load('station', null));

  const ui = {
    /** @type {string | null} The tab a person picked; null follows the clock. */
    tab: null,
    tabFor: '',
    /** @type {any} */
    box: null,
    /** @type {{ bad: boolean, text: string } | null} */
    line: null,
    busy: false,
    /** @type {string} The match whose sent count is open again. */
    reopened: '',
    turned: Boolean(load('turned', false)),
    /** What the core says when this tablet has no seat any more. */
    noPlace: '',
  };
  /** Kept for one run of a match, so a reload changes nothing. `first` is what this scorer said about the HUBs, until the core has an answer. @type {{ run: string, checked: string[], first: string | null, undo: Array<{ label: string, set?: Record<string, any>, check?: string }> }} */
  let mem = load('hand', { run: '', checked: [], first: null, undo: [] });
  const keep = () => save('hand', mem);

  /** The match this tablet scores now: the one that runs or waits for its count, else the next one. */
  const match = () => {
    const all = /** @type {any[]} */ (entry.context?.matches ?? []);
    const field = params.get('field') ?? entry.context?.station?.fieldId;
    const mine = field ? all.filter((m) => m.fieldId === field) : all;
    const by = (/** @type {string} */ s) => mine.find((m) => m.state === s);
    return by('running') ?? by('scoring') ?? by('underReview') ?? by('loaded') ?? mine[0] ?? null;
  };
  const record = (/** @type {any} */ m) => newestRun(tabletState()?.matches?.byKey?.[m?.matchKey], m);
  const stateOf = (/** @type {any} */ m) => (['loaded', 'running', 'aborted'].includes(record(m)?.state) ? record(m).state : m.state);
  const clock = () => {
    const m = match();
    const r = record(m);
    return clockOf(season, m ? { state: stateOf(m), startedAt: r?.startedAt ?? null, stoppedAt: r?.stopped?.at ?? null } : null, tabletNow());
  };
  const values = () => entry.values(match()?.matchKey ?? '');
  const shape = () => layoutOf(match()?.paths ?? {});
  const crew = () => Boolean(tabletState()?.cards);
  const bySide = (/** @type {string} */ f) => `s.${shape().side}.${f}`;
  const count = (/** @type {string} */ p) => Number(values()[p] ?? 0);

  const runOf = (/** @type {any} */ m) => (m ? `${m.matchKey}|${record(m)?.startedAt ?? ''}` : '');
  const remember = () => {
    const run = runOf(match());
    if (run && run !== mem.run) {
      mem = { run, checked: [], first: null, undo: [] };
      Object.assign(ui, { tab: null, box: null, reopened: '' });
      keep();
    }
  };
  /** Changes one value and remembers how it was. @param {string} path @param {any} value @param {string} label */
  const set = (path, value, label) => {
    const m = match();
    if (!m) return;
    const i = m.paths[path] ?? {};
    const v = typeof value === 'number' ? Math.min(i.max ?? 999, Math.max(i.min ?? 0, value)) : value;
    const was = values()[path];
    if (v === was) return;
    mem.undo = [...mem.undo.slice(-19), { label, set: { [path]: was ?? (i.kind === 'boolean' ? false : i.kind === 'choice' ? 'none' : (i.min ?? 0)) } }];
    keep();
    entry.set(m.matchKey, { [path]: v });
  };
  const check = (/** @type {string} */ id) => {
    if (!mem.checked.includes(id)) {
      mem.checked.push(id);
      mem.undo.push({ label: 'CHECK', check: id });
      keep();
    }
    redraw();
  };
  const undo = () => {
    const u = mem.undo.pop();
    if (!u) return;
    if (u.check) mem.checked = mem.checked.filter((x) => x !== u.check);
    keep();
    if (u.set) entry.set(match().matchKey, u.set);
    redraw();
  };

  // ---- parts

  const over = () => ['scoring', 'underReview'].includes(stateOf(match()));
  const pad = (/** @type {string} */ path, /** @type {string} */ says) => {
    const i = match().paths[path];
    ui.box = { kind: 'type', path, says, max: i?.max ?? 999, pad: { text: String(count(path)), fresh: true } };
    redraw();
  };
  const type = () => h('span', { class: 'pen' }, icon('pen'), 'TYPE IT');
  const status = () => {
    const s = entry.status(match().matchKey);
    if (s === 'refused') return note('warn', 'NOT TAKEN', 'bad');
    // Nothing was entered yet, so nothing is saved.
    if (!Object.keys(values()).length) return entry.offline ? note('nolink', 'NO LINK', 'bad') : null;
    if (entry.disk && !entry.offline && s === 'waiting') return note('warn', DISK_NOTE, 'bad');
    if (entry.offline || s === 'waiting') return note('clock', 'SAVED ON THIS TABLET', 'bad');
    if (s === 'sending') return note('clock', 'SENDING', '');
    return note('check', 'SAVED');
  };
  const score = () => {
    const side = shape().side;
    if (!side || shape().kind === 'flowers') return null;
    const s = tabletLive()[match().matchKey]?.find((x) => x.id === side)?.score;
    return s === undefined ? null : h('span', {}, 'SCORE ', h('b', {}, String(s)));
  };
  const undoBtn = () => {
    const u = mem.undo.at(-1);
    return btn('ghost', u ? undo : null, icon('undo'), `UNDO${u ? ` ${u.label}` : ''}`);
  };
  /** What still asks for a look after the match. @returns {Array<[string, string, string]>} id, name, value */
  const toCheck = () => {
    const m = match();
    const l = shape();
    if (l.kind !== 'tips') return [];
    const teams = m.sides.find((/** @type {any} */ s) => s.id === l.side)?.teams ?? [];
    const park = robotPaths(m.paths, l.side ?? '', 'teleopPark');
    return /** @type {Array<[string, string, string]>} */ ([
      [bySide('cellElements'), 'LEFT IN CELL', String(count(bySide('cellElements')))],
      [bySide('gardenElements'), 'GARDEN', String(count(bySide('gardenElements')))],
      ...park.map((p, i) => [p, `${teams[i]} PARK`, values()[p] === true ? 'YES' : 'NO']),
      ...(l.flowers ? [['flowers', 'FLOWERS', 'NOT SEEN']] : []),
    ]).filter(([id]) => !mem.checked.includes(id));
  };
  const done = async () => {
    const m = match();
    ui.box = null;
    ui.busy = true;
    redraw();
    const fill = Object.fromEntries(Object.entries(m.paths).map(([p, i]) => [p, /** @type {any} */ (i).kind === 'boolean' ? false : /** @type {any} */ (i).kind === 'choice' ? 'none' : (/** @type {any} */ (i).min ?? 0)]));
    const ok = await entry.final(m.matchKey, fill);
    ui.busy = false;
    if (ok) ui.reopened = '';
    else ui.line = { bad: true, text: entry.held.length ? 'The desk did not take it. Read why, then try again.' : 'Not sent yet. It goes by itself when the link is back.' };
    redraw();
  };
  const doneBtn = () => {
    if (!over()) return locked('DONE', 'AFTER MATCH');
    if (ui.busy) return stays('done', locked('SENDING'));
    const left = toCheck().length;
    return left ? stays('done asks', btn('more2', () => { ui.box = { kind: 'left' }; redraw(); }, 'DONE', h('span', { class: 'at' }, `${left} TO CHECK`))) : sends(stays('done', btn('go', () => void done(), 'DONE')));
  };
  const trouble = () => (entry.offline ? 'link' : stateOf(match()) === 'aborted' ? 'stop' : '');
  const label = () => (entry.context?.station?.label ?? entry.station ?? 'SCORER').toUpperCase();
  const who = () => {
    const l = label();
    return /SCORER|FLOWERS/.test(l) ? l : shape().kind === 'flowers' ? 'FLOWERS' : `${l} SCORER`;
  };
  const top = (/** @type {any[]} */ right) => bar({ who: who(), tone: tone(shape().side ?? ''), match: match() ? matchShort({ ...match(), scheduledStart: '' }) : '', right, link: !entry.offline });

  // ---- FRC

  const phase = () => (inAuto(season, clock()) ? 'auto' : 'teleop');
  const tab = () => {
    const p = phase();
    if (ui.tabFor !== p) Object.assign(ui, { tabFor: p, tab: null });
    return ui.tab ?? p;
  };
  const tabBar = (/** @type {Array<[string, string]>} */ list) => tabs(list, tab(), (id) => {
    ui.tab = id;
    if (id === 'flowers' && over()) check('flowers');
    redraw();
  });
  /** Whose HUB is on in SHIFT 1. The core holds it for every tablet and screen; this tablet's own answer counts only until then. */
  const first = () => record(match())?.goalFirst?.side ?? mem.first;
  const hub = () => (phase() === 'auto' ? null : goalAt(season.pack?.goalShifts, season.pack?.periods ?? [], clock().elapsed, shape().side ?? '', first()));
  const inShift = () => /^shift/.test(clock().periodId ?? '');
  /** Also sent again by itself, so it leaves every open box alone: somebody may be typing in it. */
  const say = async (/** @type {string} */ side) => {
    const m = match();
    mem.first = side;
    keep();
    redraw();
    const r = await post('/api/match/goal-first', { matchKey: m.matchKey, startedAt: record(m)?.startedAt ?? null, first: side });
    if (r.ok) return;
    // With no link the answer waits here; the next good answer of the core sends it again.
    if (r.status !== 0) {
      mem.first = null;
      keep();
      ui.line = { bad: true, text: r.says ?? 'That did not work.' };
    }
    redraw();
  };
  const hubStrip = () => {
    const side = shape().side ?? '';
    const off = side === 'red' ? 'blue' : 'red';
    if (stateOf(match()) !== 'running' || phase() === 'auto' || !season.pack?.goalShifts) return strip('');
    const x = hub();
    if (inShift() && first() === null) {
      // SHIFT 1 and 3 have the same HUB, SHIFT 2 and 4 the other one.
      const odd = Number(clock().periodId?.slice(5)) % 2 === 1;
      return strip(h('b', { class: 'num whb' }, 'WHICH HUB IS ON?'), h('span', { class: 'hbs' }, ...['red', 'blue'].map((s) => btn(s, () => void say(odd ? s : s === 'red' ? 'blue' : 'red'), s.toUpperCase()))));
    }
    if (ui.box?.kind === 'switch') return strip(h('b', { class: 'num whb' }, x?.on ? `${side.toUpperCase()} OFF, ${off.toUpperCase()} ON?` : `${side.toUpperCase()} ON, ${off.toUpperCase()} OFF?`), h('span', { class: 'hbs' }, btn('go', () => { ui.box = null; void say(first() === 'red' ? 'blue' : 'red'); }, icon('swap'), 'SWITCH'), btn('gh', () => { ui.box = null; redraw(); }, 'CANCEL')));
    const sec = live(() => `:${String(hub()?.sec ?? 0).padStart(2, '0')}`);
    const pill = !x ? null : x.late ? h('span', { class: 'pill yes' }, icon('clock'), 'STILL COUNT ', sec) : x.on ? h('span', { class: 'pill yes' }, icon('check'), 'HUB ACTIVE ', sec) : h('span', { class: 'pill no' }, icon('x'), 'HUB OFF ', sec);
    return strip(pill, inShift() ? btn('swh', () => { ui.box = { kind: 'switch' }; redraw(); }, icon('swap'), 'SWITCH HUB...') : null);
  };
  const frcPage = () => {
    const m = match();
    const auto = tab() === 'auto';
    const [f, o] = auto ? ['autoFuel', 'teleopFuel'] : ['teleopFuel', 'autoFuel'];
    const p = bySide(f ?? '');
    const word = auto ? 'AUTO FUEL' : 'TELEOP FUEL';
    const n = count(p);
    const add = (/** @type {number} */ by) => () => set(p, count(p) + by, `${by > 0 ? '+' : '-'}${Math.abs(by)}`);
    const l = shape();
    const side = l.side ?? '';
    const teams = m.sides.find((/** @type {any} */ s) => s.id === side)?.teams ?? [];
    const rp = robotPaths(m.paths, side, auto ? 'autoTower' : 'towerLevel');
    const on = rp.map((x) => (auto ? (values()[x] === true ? 1 : 0) : count(x)));
    return [
      h('div', { class: 'art' }),
      top([tabBar([['auto', 'AUTO'], ['teleop', 'TELEOP']])]),
      plate({ y: 122, w: 250, h: 92, size: 50, clock, st: trouble(), per: (c) => c.periodId === 'teleop' ? 'TELEOP' : (c.periodLabel.split(' after ')[0] ?? '').toUpperCase() }),
      hubStrip(),
      h('section', { class: 'pan cnt' }, repeats(named('Take one off', btn('gh', n > 0 ? add(-1) : null, '\u22121')), `${p} -1`), named('Type the number', btn('val num', () => pad(p, word), h('span', { class: 'fu' }, h('span', {}, word), h('span', { class: 'au' }, `${auto ? 'TELEOP' : 'AUTO'} ${count(bySide(o ?? ''))}`)), icon('ball'), h('b', { class: 'lead1' }, String(n)), type())), repeats(btn('act one', add(1), '+1'), `${p} +1`), h('div', { class: 'col' }, repeats(btn('alt', add(5), '+5'), `${p} +5`), repeats(btn('alt', add(10), '+10'), `${p} +10`))),
      l.climbs ? climbs({ side, teams: teams.map((/** @type {string} */ t, /** @type {number} */ i) => ({ team: t, level: on[i] ?? 0 })), cap: auto ? 1 : 3, what: auto ? 'auto' : 'teleop', full: auto && on.filter(Boolean).length >= 2, pick: (i, v) => set(rp[i] ?? '', auto ? v === 1 : v, 'CLIMB') }) : null,
      foot([status(), score()], [undoBtn(), doneBtn()]),
    ];
  };

  // ---- FTC

  /** A box that is settled only after the match asks for one look. @param {string} id @param {string} word */
  const tag = (id, word) => (!over() ? h('small', {}, 'FINAL AT', h('br'), 'THE END') : mem.checked.includes(id) ? btn('tg2 okd', () => check(id), icon('check'), 'CHECKED') : btn('tg2', () => check(id), word));
  const ftcPage = () => {
    const m = match();
    const l = shape();
    const side = l.side ?? '';
    const auto = tab() === 'auto';
    const teams = m.sides.find((/** @type {any} */ s) => s.id === side)?.teams ?? [];
    const boxes = auto ? [['autoTips', 'AUTO TIPS'], ...FTC_BOXES.slice(1)] : FTC_BOXES;
    const box = (/** @type {string[]} */ [f, word]) => {
      const p = bySide(f ?? '');
      const ends = f === 'cellElements' || f === 'gardenElements';
      if (auto && ends) return h('div', { class: 'pan cls' }, h('div', { class: 'hd' }, h('span', { class: 'lab' }, word)), h('div', { class: 'aft' }, icon('lock'), 'AFTER AUTO'));
      const change = (/** @type {number} */ by) => () => {
        set(p, count(p) + by, word?.split(' ').at(-1) ?? '');
        if (ends && over()) check(p);
      };
      return h('div', { class: `pan${ends && over() && !mem.checked.includes(p) ? ' nw' : ''}` }, h('div', { class: 'hd' }, h('span', { class: 'lab' }, word), ends ? tag(p, 'COUNT NOW') : auto ? null : h('small', {}, `AUTO ${count(bySide('autoTips'))}`)), named('Type the number', btn('val num', () => pad(p, word ?? ''), String(count(p)), type())), h('div', { class: 'k' }, repeats(named('Take one off', btn('gh', count(p) > 0 ? change(-1) : null, icon('minus'))), `${p} -1`), repeats(named('Add one', btn('act', change(1), icon('plus'))), `${p} +1`)));
    };
    const rows = auto ? [['autoLeave', 'LEAVE'], ['autoPark', 'PARK']] : [['teleopPark', 'PARK']];
    return [
      h('div', { class: 'art' }),
      top([tabBar([['auto', 'AUTO'], ['teleop', 'TELEOP'], ...(l.flowers ? [/** @type {[string, string]} */ (['flowers', 'FLOWERS'])] : [])])]),
      plate({ y: 122, w: 230, h: 92, size: 50, clock, st: trouble(), bar: season }),
      h('section', { class: 'trio' }, ...boxes.map(box)),
      h('section', { class: 'bots pk' }, ...teams.map((/** @type {string} */ t, /** @type {number} */ i) => {
        const park = robotPaths(m.paths, side, 'teleopPark')[i] ?? '';
        return h('div', { class: `bot${!auto && over() && !mem.checked.includes(park) ? ' nw' : ''}` }, h('div', { class: 'h num' }, t, auto ? null : over() ? tag(park, 'CHECK NOW') : h('small', {}, 'FINAL AT THE END')), h('div', { class: 'ys' }, ...rows.map(([f, word]) => {
          const p = robotPaths(m.paths, side, f ?? '')[i] ?? '';
          const pick = (/** @type {boolean} */ v) => () => {
            set(p, v, word ?? '');
            if (!auto && over()) check(p);
          };
          const v = values()[p];
          const on = v === true;
          return h('div', { class: 'yn', role: 'group', 'aria-label': `${t} ${word}` }, h('span', { class: 'lab' }, word), stays(`${p} no`, enterBtn(on ? '' : v === false ? 'act' : 'un1', pick(false), 'NO')), stays(`${p} yes`, enterBtn(on ? 'act' : '', pick(true), 'YES')));
        })));
      })),
      foot([status(), score()], [undoBtn(), doneBtn()]),
    ];
  };
  const flowersPage = () => {
    const v = values();
    const turn = ui.turned;
    const at = (/** @type {number} */ i) => (turn ? 3 - i : i);
    const own = (/** @type {number} */ i) => String(v[`f.flowerOwner.${i}`] ?? 'none');
    const n = (/** @type {number} */ i) => count(`f.flowerElements.${i}`);
    const points = (/** @type {string} */ id) => season.pack?.scoringFields?.find((/** @type {any} */ f) => f.id === id)?.points ?? 0;
    const worth = (/** @type {string} */ s) => [0, 1, 2, 3].reduce((a, i) => a + (own(i) === s ? n(i) * points('flowerElements') + points('flowerOwner') : 0) + (v[`f.flowerBottomNectar.${i}`] === s ? points('flowerBottomNectar') : 0), 0);
    const flower = (/** @type {number} */ k) => {
      const i = at(k);
      const name = String(SPOTS[i]?.[0]);
      const p = `f.flowerElements.${i}`;
      const whose = (/** @type {string} */ word, /** @type {string} */ path) => h('div', { class: 'ow', role: 'group', 'aria-label': `${name} ${word} NECTAR` }, h('span', { class: 'lab' }, word, h('br'), 'NECTAR'), ...['red', 'none', 'blue'].map((x) => {
        const on = String(v[path] ?? 'none') === x;
        return stays(`${path} ${x}`, enterBtn(on ? `on ${x}` : '', () => set(path, x, name), x.toUpperCase()));
      }));
      return h('div', { class: `pan fw f${k}` }, h('div', { class: 'hd num' }, name), h('div', { class: 'fc' }, repeats(named('Take one off', btn('gh', n(i) > 0 ? () => set(p, n(i) - 1, name) : null, icon('minus'))), `${p} -1`), named('Type the number', btn('val num', () => pad(p, name), String(n(i)))), repeats(named('Add one', btn('dk', () => set(p, n(i) + 1, name), icon('plus'))), `${p} +1`)), whose('TOP', `f.flowerOwner.${i}`), whose('BOTTOM', `f.flowerBottomNectar.${i}`));
    };
    const l = shape();
    return [
      top(l.kind === 'tips' ? [tabBar([['auto', 'AUTO'], ['teleop', 'TELEOP'], ['flowers', 'FLOWERS']])] : []),
      plate({ y: 122, w: 230, h: 92, size: 50, clock, st: trouble(), bar: season }),
      h('section', { class: 'fws' }, ...[0, 1, 2, 3].map(flower), h('div', { class: 'mid' }, h('div', { class: 'fld' }, fieldMap(), ...SPOTS.map(([, x, y], i) => h('b', { class: `num ${own(i)}`, style: `left:${(((turn ? 100 - Number(x) : Number(x)) + 12) / 124) * 100}%;top:${(((turn ? 100 - Number(y) : Number(y)) + 8) / 116) * 100}%` }, String(n(i))))), h('span', { class: 'lab' }, turn ? 'FAR SIDE' : 'AUDIENCE'), btn('', () => { ui.turned = !turn; save('turned', ui.turned); redraw(); }, icon('redo'), 'TURN VIEW'), h('div', { class: 'fpt' }, ...['red', 'blue'].map((s) => h('span', { class: s }, h('b', { class: 'num' }, String(worth(s))), 'PTS'))))),
      foot([status(), score()], [undoBtn(), doneBtn()]),
    ];
  };
  const fieldMap = () => h('div', { class: `fmap${ui.turned ? ' turn' : ''}`, 'aria-hidden': 'true' }, h('i', { class: 'red' }), h('i', { class: 'blue' }), h('i', { class: 'mat' }));

  // ---- pages between matches

  const sentPage = () => {
    const open = stateOf(match()) === 'scoring' || crew();
    return [
      top([]),
      h('section', { class: 'said' }, icon('check'), h('div', { class: 'num' }, 'DONE'), h('p', {}, 'Your count is with the head referee.')),
      // On the left: DONE is on the right of the page it opens.
      foot([open ? btn('ghost', () => { ui.reopened = match().matchKey; redraw(); }, icon('pen'), 'CHANGE MY COUNT') : null, status(), score()], [open ? null : locked('IN REVIEW')]),
    ];
  };
  /** What happened to the match on this field when there is nothing to score: the core lists a stopped match for no scorer. @returns {[string, string] | null} */
  const stoppedNow = () => {
    if (match()) return null;
    const all = tabletState()?.matches;
    const field = params.get('field') ?? entry.context?.station?.fieldId;
    const states = Object.entries(all?.onField ?? {}).filter(([f]) => !field || f === field).map(([, k]) => all.byKey[k ?? '']?.state);
    if (states.includes('aborted')) return ['MATCH STOPPED', 'Your count is kept. Wait for the head referee.'];
    if (states.includes('replayPending')) return ['REPLAY', 'The match starts again from zero.'];
    return null;
  };
  const noPlacePage = () => [
    bar({ who: 'SCORER', match: '', right: [], link: !entry.offline }),
    h('section', { class: 'idle' }, h('h1', {}, 'This tablet has no place'), h('p', {}, 'Scan the QR code of your place at the desk.'), h('div', { class: 'btns' }, btn('go', signIn, 'SIGN IN HERE'))),
    foot([note('warn', 'NO PLACE', 'bad')], [locked('WAIT', 'FOR A PLACE')]),
  ];
  const waitPage = (/** @type {string} */ title, /** @type {string} */ text) => [
    top([]),
    h('section', { class: `here ${stoppedNow() ? 'wait1' : tone(entry.context?.station?.side ?? '') || 'wait1'}` }, h('div', { class: 'num', style: 'font-size:84px' }, title), h('p', { style: 'font-size:28px' }, text), match() ? h('div', { class: 'tm' }, ...match().sides.filter((/** @type {any} */ s) => s.id === shape().side).flatMap((/** @type {any} */ s) => s.teams.map((/** @type {string} */ t) => h('b', {}, t)))) : null),
    foot([entry.offline ? note('nolink', 'NO LINK', 'bad') : note('check', 'READY')], [locked('WAIT', 'FOR THE MATCH')]),
  ];
  /** Takes a station. With a crew it is a seat, and a seat has one tablet. @param {string} id */
  const take = async (id) => {
    const r = crew() ? await post('/api/crew/seat', { seatId: id }) : { ok: true };
    ui.line = r.ok ? null : { bad: true, text: /** @type {any} */ (r).says ?? 'That did not work.' };
    if (r.ok) {
      save('station', id);
      entry.use(id);
    }
    void beat();
  };
  const stationPage = () => [
    bar({ who: 'SCORER', match: '', right: [], link: !entry.offline }),
    h('section', { class: 'idle' }, h('h1', {}, 'What does this tablet score?'), params.get('station') && entry.station ? h('p', {}, 'The link names a station this event does not have.') : null, h('div', { class: 'plc' }, ...(entry.context?.stations ?? []).filter((/** @type {any} */ s) => !/NEAR|FAR/.test(s.label ?? '')).map((/** @type {any} */ s) => btn(tone(s.side ?? s.sides?.[0] ?? '') || 'dk', () => void take(s.stationId), (s.label ?? s.stationId).toUpperCase(), s.field ? h('small', {}, s.field) : null)))),
    foot([note('check', 'READY')], []),
  ];

  /** @returns {'noPlace' | 'station' | 'wait' | 'stopped' | 'sent' | 'fuel' | 'tips' | 'flowers'} */
  const pageOf = () => {
    const c = entry.context;
    if (ui.noPlace) return 'noPlace';
    if (c && !c.station) return 'station';
    const m = match();
    if (!c || !m) return 'wait';
    const s = stateOf(m);
    if (s === 'loaded') return 'wait';
    const final = m.myEntry?.final === true || entry.finalQueued(m.matchKey);
    if ((s === 'scoring' || s === 'underReview') && final && ui.reopened !== m.matchKey && !ui.busy) return 'sent';
    const l = shape();
    if (l.kind === 'tips' && tab() === 'flowers') return 'flowers';
    return /** @type {'fuel' | 'tips' | 'flowers' | null} */ (l.kind) ?? 'wait';
  };

  const boxOf = () => {
    const b = ui.box;
    if (b?.kind === 'type') {
      return numberBox({ title: b.says, says: 'Type the number', pad: b.pad, max: b.max, change: redraw, cancel: () => { ui.box = null; redraw(); }, save: (n) => {
        ui.box = null;
        set(b.path, n, `${b.says.split(' ').at(-1)}`);
        if (over() && /cell|garden/.test(b.path)) check(b.path);
        redraw();
      } });
    }
    if (b?.kind === 'left') {
      const left = toCheck();
      return ask(`${some(left.length, 'box', 'boxes')} not checked`, '', h('div', { class: 'nc2' }, ...left.map(([, name, v]) => h('div', {}, h('span', { class: 'lab' }, name), h('b', { class: 'num', style: v.length > 4 ? 'font-size:28px' : '' }, v)))), h('div', { class: 'da half2' }, btn('gh', () => { ui.box = null; redraw(); }, 'GO BACK'), stays(`right ${left}`, btn('go', () => void done(), 'COUNT IS RIGHT'))));
    }
    if (b?.kind === 'held') {
      const x = entry.held[0];
      if (!x) return [];
      return ask('The desk did not take this', x.title, h('p', { style: 'font:600 26px/1.3 var(--body)' }, [x.says, ...x.problems].join(' ')), h('div', { class: 'lst' }, ...x.lines.map(([l, v]) => h('div', { class: 'vl' }, h('span', {}, l), h('b', {}, v)))), h('div', { class: 'da ed3' }, btn('gh', () => { ui.box = null; redraw(); }, 'CLOSE'), btn('rm', () => { ui.box = null; entry.discard(x); }, 'THROW AWAY'), entry.canRetry(x) ? stays(`again ${x.item.seq}`, btn('go', () => { ui.box = null; entry.retry(x); }, 'SEND AGAIN')) : btn('lockd', null, icon('lock'), 'FROM AN EARLIER RUN')));
    }
    return [];
  };

  const view = () => {
    remember();
    const p = pageOf();
    const m = match();
    const c = clock();
    const x = p === 'fuel' && stateOf(m) === 'running' ? hub() : null;
    const off = Boolean(x && !x.on && !x.late && tab() === 'teleop');
    const side = tone(shape().side ?? '');
    const back = m?.sentBack && m.myEntry?.final !== true;
    return {
      name: `${p === 'flowers' || p === 'tips' ? 'tips' : p}|${m?.matchKey ?? ''}`,
      // The HUB question covers nothing: the count goes on under it.
      box: ui.box && ui.box.kind !== 'switch' ? ui.box.kind : '',
      cls: p === 'fuel' || p === 'tips' ? `side ${side} scr${off ? ' off' : ''}${p === 'fuel' && !shape().climbs ? ' nob' : ''}` : side,
      key: [Boolean(known()), entry.context?.matches, entry.context?.station, entry.context?.stations, entry.taken, entry.offline, entry.disk, stoppedNow(), m && stateOf(m), m && values(), m && entry.status(m.matchKey), entry.held.map((h1) => [h1.item.seq, h1.says]), ui, mem, m && tabletLive()[m.matchKey], m && first(), c.periodId, c.phase, x?.on, x?.late, phase(), Boolean(season.pack)],
      body: () => [
        ...(p === 'station' ? stationPage() : p === 'noPlace' ? noPlacePage() : p === 'wait' ? waitPage(...(stoppedNow() ?? /** @type {[string, string]} */ (!known() ? ['READING THE MATCH', READING_SAYS] : [m ? 'READY' : 'NO MATCH YET', entry.context?.says ?? (m ? 'It opens when the match starts.' : 'The desk loads the next match.')]))) : p === 'sent' ? sentPage() : p === 'fuel' ? frcPage() : p === 'tips' ? ftcPage() : flowersPage()),
        // The line would lie over the buttons of its own box.
        ui.box?.kind === 'held' ? null : entry.held.length ? toast({ bad: true, text: `Not taken: ${entry.held[0]?.title}. ${entry.held[0]?.says}`, more: [btn('', () => { ui.box = { kind: 'held' }; redraw(); }, 'LOOK')], close: () => { ui.box = { kind: 'held' }; redraw(); } })
          : entry.taken ? h('div', { class: 'toast bad1', role: 'alert' }, icon('warn'), h('span', {}, entry.taken))
          : back ? h('div', { class: 'toast bad1', role: 'alert' }, icon('undo'), h('span', {}, `The head referee sent it back${m.sentBack.reason ? `: ${m.sentBack.reason}` : ''}. Check it, then press DONE.`))
          : m && stateOf(m) === 'aborted' ? h('div', { class: 'toast bad1', role: 'alert' }, icon('stop'), h('span', {}, 'MATCH STOPPED. Wait for the head referee.'))
          : ui.line ? toast({ ...ui.line, close: () => { ui.line = null; redraw(); } }) : null,
        ...boxOf(),
      ],
    };
  };

  // ---- the core

  let asking = false;
  let signing = false;
  /** Another sign-in. A tablet that lost its place picks one again. */
  const signIn = () => {
    signing = true;
    page?.stop();
    page = null;
    signInForm(app, [['scorer', 'Scorer']], () => {
      signing = false;
      if (ui.noPlace) {
        ui.noPlace = '';
        save('station', null);
        entry.use(null);
      }
      void beat();
    }, 'Scorer tablet');
  };
  const beat = async () => {
    if (asking || signing) return;
    asking = true;
    try {
      // A read of the season that failed is asked for again with each beat.
      if (!seasonRead) takeSeason(tabletState());
      const r = await entry.refresh();
      const lost = r.status === 403 && /** @type {any} */ (r).code === 'noPlace';
      if (!lost && (r.status === 401 || r.status === 403)) return signIn();
      if (lost || r.ok) ui.noPlace = lost ? (/** @type {any} */ (r).says ?? 'No place') : '';
      // Values without a drawing here, such as one robot each: the page that lists them all.
      const m = match();
      if (r.ok && m && Object.keys(m.paths).length && !shape().kind) {
        params.set('look', 'list');
        return void location.replace(`${location.pathname}?${params}`);
      }
      if (r.ok && m && mem.first && sayAgain(mem, runOf(m), m, record(m))) void say(mem.first);
      page ??= mountStage(app, view);
      redraw();
    } finally {
      asking = false;
    }
  };
  const takeSeason = followSeason((s) => {
    season = s;
    seasonRead = true;
    entry.reconcile();
    redraw();
  });
  onTabletState((state) => {
    takeSeason(state);
    entry.reconcile();
    redraw();
  });
  void beat().then(() => entry.here());
  setInterval(() => void beat(), 1500);
  setInterval(() => void entry.here(), 5000);
  window.addEventListener('online', () => void entry.flush());
}
