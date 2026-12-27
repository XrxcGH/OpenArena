/**
 * Referee crew routes, spliced into API_ROUTES (allinone/api.ts). The rules are
 * in crew.ts. Here: which roles may ask, the head referee PIN, the join links,
 * and the check for the head referee on the routes that were there before.
 */

import { cleanCode, crewRefusal, says, type Role } from '@openarena/domain';
import { codeDevice } from '../desk/access.js';
import { sessionCookie } from '../desk/request.js';
import { secondNever } from '../desk/second-desk.js';
import type { ApiDeps, ApiRoute } from './api.js';
import { deviceRef } from './crew-access.js';
import type { CommandResult } from './engine.js';
import type { Crew } from './crew.js';

type Ctx = Parameters<ApiRoute['handle']>[1];
type Reply = Awaited<ReturnType<ApiRoute['handle']>>;
type Refusal = Exclude<CommandResult, { ok: true }>;

const HEAD: Role[] = ['official', 'desk'];
const CALLER: Role[] = ['referee', 'official', 'desk'];

const no = (r: Refusal | ReturnType<typeof crewRefusal>): Reply => {
  const { status, says: text, problems, code, signIn, body } = r as Refusal;
  return { status, body: { ok: false, says: text, ...(code ? { code } : {}), ...(problems ? { problems } : {}), ...(signIn ? { signIn } : {}), ...((body as object | undefined) ?? {}) } };
};

/** A success has what the route answers with beside `ok`, not under `result`. */
function reply(r: CommandResult<unknown>): Reply {
  if (!r.ok) return no(r);
  return { status: 200, body: { ok: true, seq: r.events.at(-1)?.seq ?? null, ...(r.says ? { says: r.says } : {}), ...((r.body as object | undefined) ?? {}) } };
}

export const source = (c: Ctx) => ({ address: (c.req.socket.remoteAddress ?? '').replace(/^::ffff:/, ''), loopback: c.loopback, issued: c.device });

function withCrew(d: ApiDeps, run: (crew: Crew) => Reply | Promise<Reply>): Reply | Promise<Reply> {
  return d.engine.crew ? run(d.engine.crew) : no(crewRefusal('noCrew'));
}

/** With the head referee at the desk, the PIN goes with each of these. The tablet typed it when it took the job. */
async function pinRefusal(d: ApiDeps, c: Ctx): Promise<Reply | null> {
  // A tablet that lost the job gets its own answer from the crew, not a wrong PIN.
  if (d.engine.crew?.setup?.headReferee !== 'desk' || d.engine.crew.movedFrom(c.actor)) return null;
  return typedPin(d, c);
}

async function typedPin(d: ApiDeps, c: Ctx): Promise<Reply | null> {
  const r = await d.crewAccess!.pinRefusal(codeDevice(c.req), c.body.pin, source(c));
  return r && no(r);
}

/**
 * The gate for a route that was there before the crew, for the match in its body: at an event with a crew only the
 * head referee may use it. `deskToo`: also the desk where it decides today. `elsewhere`: also on another device than
 * the head referee's own, with the PIN typed there. Null: go on.
 */
export async function headGate(d: ApiDeps, c: Ctx, opts: { pin?: boolean; deskToo?: boolean; elsewhere?: boolean } = {}): Promise<Reply | null> {
  const crew = d.engine.crew;
  const record = typeof c.body.matchKey === 'string' ? d.engine.state.matches.byKey[c.body.matchKey] : undefined;
  if (!crew || !record || !crew.fieldOf(record)) return null;
  if (opts.deskToo && c.actor.roles.includes('desk') && d.engine.deskDecides(record.match.matchKey)) return null;
  const refused = crew.headRefusal(c.actor, record.match.fieldId);
  const typed = opts.elsewhere === true && refused !== null && !refused.ok && (refused.code === 'headElsewhere' || refused.code === 'notHead');
  if (refused && !refused.ok && !typed) return no(refused);
  const pin = typed ? await typedPin(d, c) : opts.pin ? await pinRefusal(d, c) : null;
  if (pin) return pin;
  // The head referee decides what an Official decides elsewhere.
  if (!c.actor.roles.includes('official')) c.actor.roles = [...c.actor.roles, 'official'];
  return null;
}

const post = (path: string, roles: Role[], text: string, handle: (crew: Crew, c: Ctx, d: ApiDeps) => Reply | Promise<Reply>, signIn?: Role): ApiRoute => ({
  method: 'POST',
  path,
  roles,
  ...(signIn ? { signIn } : {}),
  loopbackOnly: false,
  says: text,
  handle: (d, c) => withCrew(d, (crew) => handle(crew, c, d)),
});

/** A route that is one command of the crew. `pin`: the head referee at the desk types it each time. */
const command = (path: string, roles: Role[], text: string, run: (crew: Crew, c: Ctx) => CommandResult<unknown>, opts: { pin?: boolean } = {}): ApiRoute =>
  post(path, roles, text, async (crew, c, d) => {
    if (opts.pin && !c.actor.roles.some((r) => HEAD.includes(r))) return no(crewRefusal('notHead'));
    return (opts.pin ? await pinRefusal(d, c) : null) ?? reply(run(crew, c));
  });

/** Gives this device a seat, in the session it has or in a new one. */
function sit(crew: Crew, c: Ctx, d: ApiDeps, seatId: string): Reply {
  const role = crew.seatRole(seatId)!;
  const taken = crew.seatTaken(seatId, c.actor.device ?? c.device);
  if (taken && !taken.ok) return no(taken);
  let token = c.sessionToken;
  let headers: Record<string, string> | undefined;
  if (!d.access.addRole(token, role)) {
    const s = d.access.startSession(role, c.device, c.req.socket.remoteAddress ?? '', true);
    token = s.token;
    headers = { 'Set-Cookie': sessionCookie({ secure: 'encrypted' in c.req.socket }, s.token, s.expiresAt, new Date(d.now())) };
  }
  d.access.dropOther(token, role === 'referee' ? 'scorer' : 'referee');
  d.access.setSeat(token, { event: d.engine.eventKey(), seatId });
  crew.sat(seatId);
  return { status: 200, body: { ok: true, seatId, role }, ...(headers ? { headers } : {}) };
}

async function setPin(d: ApiDeps, c: Ctx): Promise<Reply> {
  const pin = typeof c.body.pin === 'string' ? c.body.pin.slice(0, 256) : '';
  if (cleanCode(pin) !== cleanCode(typeof c.body.confirm === 'string' ? c.body.confirm : '')) return { status: 400, body: { ok: false, says: 'The two PINs do not match. Type the same PIN twice.' } };
  const code = typeof c.body.code === 'string' ? c.body.code.slice(0, 256) : '';
  const r = await d.access.check(codeDevice(c.req), code, source(c));
  if (!r.ok) return { status: 403, body: { ok: false, says: r.says, ...(r.lockedUntil ? { lockedUntil: r.lockedUntil } : {}) } };
  if (cleanCode(pin) === cleanCode(code)) return { status: 400, body: { ok: false, says: 'Choose a PIN that is not the admin code.' } };
  const replaced = d.crewAccess!.pinSet();
  const set = await d.crewAccess!.setPin(pin);
  if (!set.ok) return { status: 400, body: { ok: false, says: set.problems.join(' '), problems: set.problems } };
  // The two yeses of two people follow this line (two-yes.ts).
  d.configChanged('crewPin', 'admin', { replaced, device: deviceRef(c.actor.device ?? c.device), here: c.loopback });
  return { status: 200, body: { ok: true, says: 'The head referee PIN is set.' } };
}

/** POST SCORE: one press writes the score, moves the bracket, shows the result, and lets the referees move. */
async function postScore(crew: Crew, c: Ctx, d: ApiDeps): Promise<Reply> {
  const before = d.engine.state.meta.lastSeq;
  const matchKey = c.body.matchKey as string;
  let r: CommandResult;
  try {
    r = crew.commitPost(c.actor, c.body);
    if (!r.ok) return no(r);
  } catch (err) {
    if (d.engine.state.meta.lastSeq === before) throw err;
    return { status: 500, body: { ok: false, says: says('aio.partlySaved') } };
  }
  // The result is on record: a bracket that fails to follow never keeps it off the screens.
  const words = [r.says];
  try {
    const p = d.playoffs?.afterResult(c.actor);
    if (p?.says) words.push(p.says);
  } catch {
    words.push('The bracket did not follow yet. Open Alliances and playoffs.');
  }
  try {
    r.events.push(...crew.finishPost(c.actor, matchKey));
  } catch {
    return { status: 500, body: { ok: false, says: says('aio.partlySaved') } };
  }
  try {
    r.events.push(...(d.playoffs?.retime(c.actor) ?? []));
  } catch {
    // The next match sets the times again.
  }
  const backup = await d.backupNow('commit');
  return { status: 200, body: { ok: true, seq: d.engine.state.meta.lastSeq, says: words.filter(Boolean).join(' '), backup } };
}

export const CREW_API_ROUTES: readonly ApiRoute[] = [
  {
    method: 'GET',
    path: '/api/crew',
    roles: ['desk', 'official', 'admin'],
    signIn: 'desk',
    loopbackOnly: false,
    says: 'The referee crew: its setup, its tablets, and who stands where.',
    handle: (d, c) => withCrew(d, (crew) => crewView(crew, c)),
  },
  post('/api/crew/setup', ['admin'], 'Saves the referee crew of this event.', async (crew, c) => {
    const r = await crew.saveSetup(c.actor, c.body);
    if (!r.ok) return no(r);
    const v = crewView(crew, c);
    // False when it was so already: then the page has nothing of its own to undo.
    return { ...v, body: { ...(v.body as object), changed: r.events.some((e) => e.type === 'desk.crew.set') } };
  }),
  { method: 'POST', path: '/api/crew/pin', roles: ['admin'], ...secondNever('PINs are set only there.'), says: 'Sets the head referee PIN.', handle: (d, c) => withCrew(d, () => setPin(d, c)) },
  command('/api/crew/places', HEAD, 'Changes who stands where (head referee).', (crew, c) => crew.setPlaces(c.actor, c.body)),
  command('/api/crew/rotation', HEAD, 'Sets after how many matches the referees move (head referee).', (crew, c) => crew.setRotation(c.actor, c.body)),
  post('/api/crew/link', ['admin'], 'A join link for one tablet of the crew. The link before it stops working.', (crew, c, d) => {
    if (!crew.setup) return no(crewRefusal('noCrew'));
    const role = crew.seatRole(c.body.seatId);
    if (!role) return no(crewRefusal('badInput', { problem: 'The crew has no such tablet.' }));
    return { status: 200, body: { ok: true, path: `/s/${role === 'referee' ? 'ref' : 'score'}/#join=${d.crewAccess!.newJoin(c.body.seatId as string)}` } };
  }),
  post('/api/crew/link/cancel', ['admin'], 'Stops a join link.', (_crew, c, d) => {
    if (typeof c.body.seatId === 'string') d.crewAccess!.cancelJoin(c.body.seatId);
    return { status: 200, body: { ok: true } };
  }),
  post('/api/crew/free', ['desk', 'admin'], 'Frees the seat of a tablet, so another one can join.', async (crew, c) => reply(await crew.freeSeat(c.actor, c.body.seatId))),
  post('/api/crew/join', [], 'A tablet joins the crew with the code of its join link.', (crew, c, d) => {
    const seatId = d.crewAccess!.joinSeat(c.body.token, c.device);
    if (!seatId || !crew.seatRole(seatId)) return no(crewRefusal('linkBad'));
    const r = sit(crew, c, d, seatId);
    if (r.status === 200) d.crewAccess!.useJoin(seatId, c.device);
    return r;
  }),
  post('/api/crew/seat', ['referee', 'scorer'], 'A signed-in tablet takes its seat on the crew.', (crew, c, d) => {
    const role = crew.seatRole(c.body.seatId);
    // A tablet that joined with a link stays what its link said, and never takes the place of somebody else.
    if (!role || c.actor.joined || !c.actor.roles.includes(role)) return no(crewRefusal('noPlace'));
    return sit(crew, c, d, c.body.seatId as string);
  }),
  post('/api/head-referee/claim', HEAD, 'This device becomes the head referee of a field, with the PIN.', async (crew, c, d) => {
    if (!crew.setup) return no(crewRefusal('noCrew'));
    const refused = await d.crewAccess!.pinRefusal(codeDevice(c.req), c.body.pin, source(c));
    if (refused) return no(refused);
    const r = crew.claimHead(c.actor, c.body);
    if (!r.ok) return no(r);
    // A claim the disk refuses never takes the place of a referee tablet.
    await d.saved();
    // The job goes with this sign-in, so the next person on this device types the PIN again. The desk's own window may have none yet.
    let token = c.sessionToken;
    let headers: Record<string, string> | undefined;
    if (!d.access.session(token)) {
      const s = d.access.startSession('desk', c.device, c.req.socket.remoteAddress ?? '');
      token = s.token;
      headers = { 'Set-Cookie': sessionCookie({ secure: 'encrypted' in c.req.socket }, s.token, s.expiresAt, new Date(d.now())) };
    }
    d.access.setHead(token, d.engine.eventKey(), c.body.fieldId as string, true);
    // A tablet that was a referee's is the head referee's now: its calls count as his, and its place is free.
    if (d.access.session(token)?.roles?.includes('referee')) {
      d.access.setSeat(token, null);
      d.access.dropOther(token, 'referee');
    }
    return { ...reply(r), ...(headers ? { headers } : {}) };
  }),
  post('/api/head-referee/release', HEAD, 'This device gives the head referee job back.', async (crew, c, d) => {
    const r = crew.releaseHead(c.actor, c.body);
    if (r.ok) await d.saved();
    if (r.ok) d.access.setHead(c.sessionToken, d.engine.eventKey(), String(c.body.fieldId), false);
    return reply(r);
  }),

  {
    method: 'GET',
    path: '/api/referee/context',
    roles: ['referee'],
    loopbackOnly: false,
    says: 'What a referee tablet needs: its place, the match, and its own fouls.',
    handle: (d, c) =>
      withCrew(d, (crew) => {
        const v = crew.refereeView(c.actor);
        return 'status' in v ? no(v as Refusal) : { status: 200, body: v };
      }),
  },
  command('/api/foul/add', CALLER, 'Adds a foul.', (crew, c) => crew.addFoul(c.actor, c.body)),
  command('/api/foul/change', CALLER, 'Changes a foul: its own place, or the head referee.', (crew, c) => crew.changeFoul(c.actor, c.body)),
  command('/api/foul/remove', CALLER, 'Removes a foul, or puts it back.', (crew, c) => crew.removeFoul(c.actor, c.body)),
  command('/api/foul/count', CALLER, 'Counts one foul up or down, at an event that only counts.', (crew, c) => crew.countFoul(c.actor, c.body)),
  command('/api/foul/total', HEAD, 'Sets the total of one kind of foul (head referee).', (crew, c) => crew.setTotal(c.actor, c.body)),
  command('/api/referee/vote', CALLER, "A referee's answer to the score, or the head referee's for a place.", (crew, c) => crew.vote(c.actor, c.body)),

  command('/api/card/give', HEAD, 'Gives a card, or changes one (head referee).', (crew, c) => crew.giveCard(c.actor, c.body), { pin: true }),
  command('/api/card/take-back', HEAD, 'Takes a card back (head referee).', (crew, c) => crew.takeCardBack(c.actor, c.body), { pin: true }),
  command('/api/card/red-first', HEAD, 'Says whose red card came first (head referee).', (crew, c) => crew.setRedFirst(c.actor, c.body), { pin: true }),
  command('/api/review/submit', HEAD, 'Sends the score to the desk (head referee).', (crew, c) => crew.submit(c.actor, c.body)),
  command('/api/review/take-back', HEAD, 'Takes the score back from the desk (head referee).', (crew, c) => crew.takeBack(c.actor, c.body)),
  command('/api/review/announced', ['desk'], 'Records that the card was read aloud.', (crew, c) => crew.announced(c.actor, c.body)),
  command('/api/review/send-back', ['desk'], 'Sends the score back to the head referee.', (crew, c) => crew.sendBack(c.actor, c.body)),
  post('/api/review/post', ['desk'], 'Posts the score the head referee sent: commits it and shows it.', postScore),
];

function crewView(crew: Crew, c: Ctx): Reply {
  const v = crew.view(c.actor);
  return 'status' in v ? no(v as Refusal) : { status: 200, body: v };
}
