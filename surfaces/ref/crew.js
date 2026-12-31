// @ts-check
/**
 * The referee pages at an event with a crew. Finds out who this tablet is (a
 * referee with a place, or the head referee with the job) and opens that page.
 * A QR code from the desk signs the tablet in; without one a person types the
 * admin code and picks a place, or types the head referee PIN.
 */

import { get, post, signInForm } from '../shared/act.js';
import { ask, bar, btn, crewLook, foot, h, icon, locked, mountStage, note, tone } from '../shared/crew-parts.js';
import { callStrip } from '../shared/call-desk.js';
import { followSeason, restartOnError } from '../shared/client.js';
import { matchTitle } from '../shared/model.js';
import { onTabletState, tabletState } from '../shared/tablet.js';
import { save, startEntry } from '../score/entry.js';
import { startCalls, unsent } from './calls.js';
import { startHead } from './head-tablet.js';
import { startReferee } from './referee-tablet.js';

restartOnError();
const app = crewLook();
/** Every page here has EMERGENCY, but not the head referee's: that one has STOP. */
const emergency = callStrip();
/** @type {any} */
let season = { pack: null, profile: null };
/** @type {{ draw: () => void, stop: () => void } | null} The page that is open. */
let page = null;

const takeSeason = followSeason((s) => {
  season = s;
  page?.draw();
});
onTabletState((state) => {
  takeSeason(state);
  entry.reconcile();
  page?.draw();
});
if (tabletState()) takeSeason(tabletState());

const entry = startEntry({ pub: tabletState, titleOf: (m) => matchTitle({ ...m, scheduledStart: '' }), changed: () => page?.draw() });
const calls = startCalls({ post, changed: () => page?.draw() });

/** Opens one page and closes the one before. @param {() => { draw: () => void, stop: () => void }} start */
function show(start) {
  page?.stop();
  page = null;
  page = start();
}

/**
 * A page with one question before the match pages.
 * @param {{ who: string, title: string, says: () => string, body?: () => any[], box?: () => any[] }} o
 */
function plain(o) {
  show(() => mountStage(app, () => ({
    name: o.title,
    key: [o.says(), Boolean(o.box?.().length)],
    cls: '',
    body: () => [bar({ who: o.who, match: '', right: [] }), h('section', { class: 'idle' }, h('h1', {}, o.title), o.says() ? h('p', {}, o.says()) : null, ...(o.body?.() ?? [])), foot([note('link', 'LINKED')], [locked('WAIT', 'FOR THE CREW')]), ...(o.box?.() ?? [])],
  })));
}

/** @type {ReturnType<typeof setTimeout> | undefined} */
let again;
const soon = () => {
  clearTimeout(again);
  again = setTimeout(() => void find(), 2000);
};

/** Reads who this tablet is, and opens its page. @param {boolean} [asHead] somebody just signed in as the head referee, also on a tablet that was a referee's */
async function find(asHead = false) {
  clearTimeout(again);
  const token = /^#join=(.+)$/.exec(location.hash)?.[1];
  if (token) {
    // The code leaves the address at once, so it is in no history and on no photo of the screen.
    history.replaceState(null, '', location.pathname + location.search);
    const r = await post('/api/crew/join', { token: decodeURIComponent(token) });
    if (r.ok && r.role === 'scorer') {
      save('station', r.seatId);
      return void location.replace('/s/score/');
    }
    if (!r.ok) {
      return plain({ who: 'REFEREE', title: 'This code did not work', says: () => r.says ?? '', body: () => [h('div', { class: 'btns' }, btn('go', () => void find(), 'SIGN IN HERE'))] });
    }
  }
  const mine = asHead ? { ok: false, status: 403 } : /** @type {any} */ (await get('/api/referee/context'));
  emergency.show(true);
  if (mine.ok) return show(() => startReferee(app, { first: mine, season: () => season, entry, calls, lost: () => void find(), signIn: () => signIn(true) }));
  if (mine.status === 0) return soon();
  if (mine.code === 'noPlace') return pickSeat(mine);
  if (mine.code === 'noCrew') return void location.reload();
  const crew = await get('/api/crew');
  if (crew.status === 0) return soon();
  if (!crew.ok) return signIn();
  if (crew.setup === null) return void location.reload();
  return head(crew);
}

/** @param {boolean} [back] this tablet is signed in already, so a wrong press can go back */
function signIn(back = false) {
  emergency.show(true);
  page?.stop();
  page = null;
  signInForm(app, [['referee', 'Referee'], ['official', 'Head referee']], (role) => void find(role === 'official'), 'Referee tablet', true);
  if (back) app.querySelector('form')?.append(btn('back', () => void find(), 'GO BACK'));
}

/** @param {any} r */
function pickSeat(r) {
  let line = r.says ?? '';
  const seats = /** @type {any[]} */ (r.seats ?? []);
  plain({
    who: 'REFEREE',
    title: seats.length ? 'Which referee are you?' : 'This tablet has no place',
    says: () => (seats.length ? line : `${line} Scan the QR code of your place at the desk.`),
    body: () => [
      h('div', { class: 'plc' }, ...seats.map((s) => btn(tone((/^(RED|BLUE)/.exec(s.label)?.[1] ?? '').toLowerCase()), async () => {
        const a = await post('/api/crew/seat', { seatId: s.seatId });
        if (a.ok) return void find();
        line = a.says ?? 'That did not work.';
        page?.draw();
      }, s.label, h('small', {}, [s.field, s.free === false ? 'In use' : 'Free'].filter(Boolean).join(', '))))),
      h('div', { class: 'btns' }, btn('gh', () => signIn(true), 'SIGN IN AGAIN')),
    ],
  });
  // The desk may give this tablet a place at any time.
  if (!seats.length) soon();
}

/** The head referee job: open the page for its holder, else ask for the PIN. @param {any} crew */
async function head(crew) {
  emergency.show(false);
  const want = new URLSearchParams(location.search).get('field');
  const fields = /** @type {any[]} */ (crew.fields ?? []);
  const field = fields.find((f) => f.head.holder === 'you' && (!want || f.fieldId === want)) ?? fields.find((f) => f.fieldId === want) ?? (fields.length === 1 ? fields[0] : null);
  if (field?.head.holder === 'you') {
    const first = await get('/api/review');
    if (!first.ok) return first.status === 0 ? soon() : signIn();
    return show(() => startHead(app, { first, fieldId: field.fieldId, season: () => season, calls, lost: () => void find() }));
  }
  if (crew.setup.headReferee === 'desk') {
    emergency.show(true);
    void calls.flush();
    // Calls made with no link never reached the desk: the person reads them out there.
    const left = () => [...calls.refused.map((x) => x.call), ...unsent(calls.calls)].map((c) => c.says);
    plain({ who: 'HEAD REFEREE', title: 'The head referee works at the desk', says: () => (left().length ? `Not saved, tell the desk: ${left().join('. ')}.` : 'The desk can change that on the Crew page.') });
    return void soon();
  }
  /** @type {string | null} */
  let on = field?.fieldId ?? null;
  let line = crew.pinSet ? '' : 'No head referee PIN is set. An admin sets it on the Crew page.';
  let over = false;
  const pin = /** @type {HTMLInputElement} */ (h('input', { type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: '12', 'aria-label': 'Head referee PIN' }));
  const claim = async (/** @type {boolean} */ takeOver) => {
    // The page draws nothing while somebody types in it.
    pin.blur?.();
    const r = await post('/api/head-referee/claim', { fieldId: on, pin: pin.value, ...(takeOver ? { takeOver: true } : {}) });
    if (r.ok) {
      pin.value = '';
      return void find();
    }
    over = r.code === 'takeOver';
    line = over ? '' : (r.says ?? 'That did not work.');
    if (!over) pin.value = '';
    page?.draw();
  };
  pin.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void claim(false);
  });
  plain({
    who: 'HEAD REFEREE',
    title: on ? 'Type the head referee PIN' : 'Which field?',
    says: () => line,
    body: () => (on
      ? [h('div', { class: 'pinb' }, pin, btn('go', () => void claim(false), 'START')), h('div', { class: 'btns' }, btn('gh', () => signIn(true), 'SIGN IN AGAIN'))]
      : [h('div', { class: 'btns' }, ...fields.map((f) => btn('gh', () => { on = f.fieldId; void head({ ...crew, fields: [f] }); }, f.label))),
        h('div', { class: 'btns' }, btn('gh', () => signIn(true), 'SIGN IN AGAIN'))]),
    box: () => (over ? ask('Another device is the head referee', '', h('p', { style: 'font:600 26px var(--body)' }, 'Take over here? The other device stops being the head referee.'), h('div', { class: 'da two2' }, btn('gh', () => { over = false; pin.value = ''; page?.draw(); }, 'CANCEL'), btn('go', () => void claim(true), icon('swap'), 'TAKE OVER HERE'))) : []),
  });
}

void find();
