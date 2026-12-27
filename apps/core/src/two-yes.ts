/**
 * The step that needs two people: the event lead with the admin code, and the head referee with their PIN or their
 * own tablet. Used to count the ranking points again (recount.ts) and to say that results are lost (log-loss.ts).
 *
 * Each yes is one line in the log (`desk.config.changed`, section `agree`), so it is still there after a restart. The
 * second yes is written together with what it decides, in one line: a full disk leaves the first yes and changes
 * nothing. A yes the disk refuses never was: it is read from the log each time, and what was decided on it while both
 * still waited is refused with it. Nothing else waits for an answer here, so Stop All and Emergency never do.
 *
 * Whoever knows the admin code can set the PIN, and so knows it. A new PIN in place of another one takes every open yes
 * back, and the device that set it gives no yes of the head referee for as long as a yes lives. The first PIN of an
 * event does neither: the desk may be the only computer, and there the head referee types a PIN of their own after the
 * event lead typed the admin code.
 */

import { createHash } from 'node:crypto';
import { canonicalize, type AnyEnvelope } from '@openarena/event-log';
import {
  PLAYOFF_SAYS,
  RECOUNT_TOLD,
  andList,
  lossOpen,
  matchName,
  packWithRules,
  YES_LIVE_MS,
  planRecount,
  qualificationStandings,
  recountChoices,
  sameHands,
  says,
  yesLives,
  type AgreeView,
  type RankMove,
  type RecountChange,
  type RecountChoice,
  type RecountPlan,
  type Role,
  type Yes,
  type YesKind,
  type YesView,
  type YesWho,
  type Yeses,
} from '@openarena/domain';
import { asking } from './answers.js';
import type { ApiDeps, ApiRoute } from './allinone/api.js';
import { deviceRef } from './allinone/crew-access.js';
import { source } from './allinone/crew-api.js';
import type { Engine } from './allinone/engine.js';
import { codeDevice } from './desk/access.js';
import type { EventLog } from './log.js';
import { LOSS_SECTION, type LossDeps } from './log-loss.js';

type Ctx = Parameters<ApiRoute['handle']>[1];
type Reply = Awaited<ReturnType<ApiRoute['handle']>>;

const AGREE = 'agree';
const WHO: Record<YesWho, string> = { eventLead: 'event lead', headReferee: 'head referee' };

interface Question {
  kind: YesKind;
  id: string;
  change?: RecountChange;
  reason?: string;
  /** The rank changes a yes to a recount was for. */
  ranks?: string;
}
interface AgreeLine extends Question {
  section: typeof AGREE;
  action: 'yes' | 'no';
  who: YesWho | 'desk';
  how?: Yes['how'];
  device?: string;
}

const no = (text: string, status = 409, more: object = {}): Reply => ({ status, body: { ok: false, says: text, ...more } });
const done = (more: object = {}): Reply => ({ status: 200, body: { ok: true, ...more } });
const idOf = (what: unknown): string => createHash('sha256').update(canonicalize(what)).digest('hex').slice(0, 12);

export interface TwoYesDeps {
  engine: Engine;
  loss: LossDeps;
  now: () => number;
  log: Pick<EventLog, 'all' | 'events' | 'waiting'>;
  /** Brings event.json up to the event level of a recount. */
  setupChanged: () => void;
}

/** The section of a new head referee PIN. With `replaced`, there was another one before it. */
export const PIN_SECTION = 'crewPin';
/** Where a PIN was set. `here`: on the OpenArena computer, where every browser is the same device. */
export interface PinSetAt {
  replaced: boolean;
  device: string;
  here: boolean;
}

/** The question of each kind that has a yes, the last no to it, and where the PIN was last replaced. */
interface Asked {
  open: Map<YesKind, Question & { yes: Yeses }>;
  no: Map<YesKind, { at: string; who: YesWho | 'desk' }>;
  pin?: PinSetAt & { at: string };
}

function follow(asked: Asked, ev: AnyEnvelope): void {
  const { open, no: noes } = asked;
  const close = (kind: YesKind): void => {
    open.delete(kind);
    noes.delete(kind);
  };
  const data = ev.data as Record<string, unknown>;
  if (ev.type === 'desk.settings.applied' && data.recount) return close('recount');
  // A yes was for the ranks that came from the scores as they were.
  if (ev.type === 'score.corrected') return void open.delete('recount');
  if (ev.type !== 'desk.config.changed') return;
  if (data.section === PIN_SECTION && data.replaced === true) {
    open.clear();
    asked.pin = { ...(data as unknown as PinSetAt), at: ev.at };
    return;
  }
  if (data.section === LOSS_SECTION && data.action === 'lost') return close('lostResults');
  if (data.section !== AGREE) return;
  const { action, kind, id, who, how, device, change, reason, ranks } = data as unknown as AgreeLine;
  if (action === 'no') {
    open.delete(kind);
    noes.set(kind, { at: ev.at, who });
    return;
  }
  const before = open.get(kind);
  noes.delete(kind);
  open.set(kind, { kind, id, ...(change ? { change } : {}), ...(reason ? { reason } : {}), ...(ranks ? { ranks } : {}), yes: { ...(before?.id === id ? before.yes : {}), [who]: { at: ev.at, how, device } } });
}

export class TwoYes {
  /** What the saved entries say, up to `#read` of this log file. */
  readonly #saved: Asked = { open: new Map(), no: new Map() };
  #read: number;

  constructor(private readonly d: TwoYesDeps) {
    for (const ev of d.log.all()) follow(this.#saved, ev);
    this.#read = d.log.events.length;
  }

  /** What is asked now. A page sees what is saved; a yes or a no also counts what waits for the disk before it. */
  #asks(): Asked {
    const { log, engine } = this.d;
    // An answer that depends on what waits goes out once that is saved (core.ts).
    void engine.state;
    for (; this.#read < log.events.length; this.#read += 1) follow(this.#saved, log.events[this.#read]!);
    if (asking.getStore()?.reads) return this.#saved;
    const now: Asked = { ...this.#saved, open: new Map(this.#saved.open), no: new Map(this.#saved.no) };
    for (const ev of log.waiting) follow(now, ev);
    return now;
  }

  #write(data: Omit<AgreeLine, 'section'>, by: string): void {
    this.d.engine.writeDesk('desk.config.changed', { section: AGREE, ...data, byRole: by }, by);
  }

  /** The yeses to this very question that still count. */
  #yes(q: Question): Yeses {
    const open = this.#asks().open.get(q.kind);
    if (open?.id !== q.id) return {};
    // A result since then may move other teams than the ones that were read.
    if (open.ranks !== undefined && open.ranks !== this.#ranks(open)) return {};
    return Object.fromEntries(Object.entries(open.yes).filter(([, y]) => yesLives(y, this.d.now())));
  }

  // -------------------------------------------------------------------------
  // The two questions
  // -------------------------------------------------------------------------

  #lost(): { q: Question; matches: string[]; losses: Array<{ file: string; lastGoodSeq: number; matches: string[] }> } | null {
    const losses = this.d.loss.losses().filter(lossOpen).map((l) => ({ file: l.file, lastGoodSeq: l.lastGoodSeq, matches: l.missingMatches ?? [] }));
    if (losses.length === 0) return null;
    return { q: { kind: 'lostResults', id: idOf(losses) }, matches: [...new Set(losses.flatMap((l) => l.matches))], losses };
  }

  /** Why nothing can be counted again now, or null. */
  recountWaits(): string | null {
    const { state } = this.d.engine;
    if (!this.d.engine.settings() || !this.d.engine.seasonPack()) return says('aio.eventNotSetUp');
    if (state.mode.fieldMode !== 'allInOne') return says('aio.notAllInOne');
    const running = Object.values(state.matches.byKey).find((r) => r.state === 'running');
    if (running) return `${matchName(running.match)} is running. Count again when it is over.`;
    if (!Object.keys(state.scoring.results).some((k) => state.matches.byKey[k]?.match.level === 'qualification')) return 'No qualification result is saved yet. Use Fix a mistake on the Event settings page.';
    return null;
  }

  #plan(change: RecountChange): RecountPlan | null {
    const { engine } = this.d;
    const season = engine.seasonPack();
    const settings = engine.settings();
    return season && settings && planRecount(season, settings, engine.state, change);
  }

  #moves(plan: RecountPlan): RankMove[] {
    const { engine } = this.d;
    const now = engine.standings().rows;
    const after = qualificationStandings(engine.state, plan.results, packWithRules(engine.seasonPack()!, plan.rules, plan.tier), engine.eventKey());
    const rank = new Map(after.rows.map((r) => [r.team, r.rank]));
    return now.filter((r) => rank.get(r.team) !== r.rank).map((r) => ({ team: r.team, from: r.rank, to: rank.get(r.team)! }));
  }

  #ranks(q: Question): string | undefined {
    const plan = q.change && this.#plan(q.change);
    return plan ? idOf(this.#moves(plan)) : undefined;
  }

  choices(): RecountChoice[] {
    const { engine } = this.d;
    const season = engine.seasonPack();
    const settings = engine.settings();
    return season && settings ? recountChoices(season, settings, engine.state.event.rules, engine.state) : [];
  }

  /** What the Results page shows before anybody says yes. */
  recountView(): object {
    const waits = this.recountWaits();
    const choices = (waits === null ? this.choices() : []).map((c) => {
      const plan = this.#plan(c)!;
      return { ...c, counted: plan.counted, changed: Object.keys(plan.matches).length, moves: this.#moves(plan) };
    });
    return { waits, choices, alliances: this.#alliances(), behind: this.d.engine.state.scoring.recounts !== undefined && this.d.engine.rankingsBehind() };
  }

  /** What stays as it is because alliance selection used the old ranks, or null. */
  #alliances(): string | null {
    const { playoffs } = this.d.engine.state;
    if (!playoffs || playoffs.selection.status === 'none') return null;
    return playoffs.bracket.published ? PLAYOFF_SAYS.correctionStays : PLAYOFF_SAYS.correctionRestart;
  }

  #recount(change: RecountChange, reason: string): Question {
    return { kind: 'recount', id: idOf([change.key, change.value, reason, this.d.engine.state.scoring.recounts?.length ?? 0]), change: { key: change.key, value: change.value }, reason };
  }

  /** The question a request is about, or why there is none. */
  #asked(c: Ctx): Question | Reply {
    const { kind, id, change, reason } = c.body as { kind?: unknown; id?: unknown; change?: Partial<RecountChange> | null; reason?: unknown };
    if (kind === 'lostResults') {
      const lost = this.#lost();
      if (!lost) return no('No results are missing any more.');
      return lost.q.id === id ? lost.q : no('The list of lost results changed. Read it again.', 409, { code: 'changed' });
    }
    if (kind !== 'recount') return no('Choose what to agree on.', 400);
    const waits = this.recountWaits();
    if (waits) return no(waits);
    const open = this.#asks().open.get('recount');
    const live = open && Object.keys(this.#yes(open)).length > 0 ? open : null;
    let q: Question;
    if (change && typeof change === 'object') {
      const why = typeof reason === 'string' ? reason.trim() : '';
      if (why.length < 3 || why.length > 200) return no('Type a reason (3 to 200 characters).', 422);
      if (typeof change.key !== 'string' || (typeof change.value !== 'number' && typeof change.value !== 'string')) return no('Choose the number that was wrong.', 400);
      q = this.#recount({ key: change.key, value: change.value }, why);
      if (live && live.id !== q.id) return no('Another recount already has a yes. Take that one back first.', 409, { code: 'changed' });
    } else {
      if (!live || live.id !== id) return no('Nobody asks for this recount any more. Start again on Results and rankings.', 409, { code: 'changed' });
      q = live;
    }
    return this.#plan(q.change!) ? q : no('This number can only go back to the official one, and it has none or it is there already.');
  }

  // -------------------------------------------------------------------------
  // Yes and no
  // -------------------------------------------------------------------------

  async give(d: ApiDeps, c: Ctx): Promise<Reply> {
    const { who } = c.body;
    if (who !== 'eventLead' && who !== 'headReferee') return no('Say who agrees: the event lead or the head referee.', 400);
    const first = this.#asked(c);
    if ('status' in first) return first;
    const device = deviceRef(c.actor.device ?? c.device);
    const at = new Date(this.d.now()).toISOString();
    let mine: Yes;
    if (who === 'eventLead') {
      const code = typeof c.body.adminCode === 'string' ? c.body.adminCode.slice(0, 256) : '';
      if (!code) return no(says('access.adminCodeNeeded'), 403);
      const r = await d.access.check(codeDevice(c.req), code, source(c));
      if (!r.ok) return no(r.says, 403, r.lockedUntil ? { lockedUntil: r.lockedUntil } : {});
      mine = { at, how: 'adminCode', device };
    } else if (typeof c.body.pin === 'string' && c.body.pin !== '') {
      const r = await d.crewAccess!.pinRefusal(codeDevice(c.req), c.body.pin, source(c));
      if (r) return no(r.says, r.status, { code: r.code });
      mine = { at, how: 'pin', device };
    } else if (d.engine.crew?.headField(c.actor) != null) {
      mine = { at, how: 'tablet', device };
    } else return no('The head referee types their PIN here, or says yes on their own tablet.', 403);

    // The code check takes a moment, and a match may have started or the other person answered since.
    const q = this.#asked(c);
    if ('status' in q) return q;
    if (who === 'headReferee' && this.#setPinHere(device, c.loopback || c.req.socket.remoteAddress === c.req.socket.localAddress)) return no('The head referee PIN was changed on this device. For 30 minutes after that, the head referee says yes on their own tablet, or types the PIN on another device.', 409, { code: 'pinChanged' });
    if (q.id !== first.id) return no('This changed in the meantime. Read it again.', 409, { code: 'changed' });
    const yes = this.#yes(q);
    const other = who === 'eventLead' ? yes.headReferee : yes.eventLead;
    if (!other) {
      const ranks = this.#ranks(q);
      this.#write({ action: 'yes', ...q, ...(ranks ? { ranks } : {}), who, how: mine.how, device }, who === 'eventLead' ? 'admin' : 'headReferee');
      return done({ decided: false, says: `The ${WHO[who]} said yes. Now the ${WHO[who === 'eventLead' ? 'headReferee' : 'eventLead']}.` });
    }
    const both = who === 'eventLead' ? { eventLead: mine, headReferee: other } : { eventLead: other, headReferee: mine };
    if (sameHands(both.eventLead, both.headReferee)) return no('Both yeses would come from this one device. The head referee types their PIN.', 409, { code: 'sameDevice' });
    return q.kind === 'recount' ? this.#countAgain(d, q, both) : this.#confirmLost(both);
  }

  /** This device replaced the PIN a short time ago, so whoever holds it may not be the head referee. `here`: this computer, also when its browser opened the network address. */
  #setPinHere(device: string, here: boolean): boolean {
    const { pin } = this.#asks();
    return pin !== undefined && Math.abs(this.d.now() - Date.parse(pin.at)) < YES_LIVE_MS && (pin.device === device || (pin.here && here));
  }

  /** Takes every yes to a question back. */
  refuse(d: ApiDeps, c: Ctx): Reply {
    const kind = c.body.kind as YesKind;
    const open = this.#asks().open.get(kind);
    if (!open || (c.body.id !== undefined && c.body.id !== open.id)) return done();
    const who = d.engine.crew?.headField(c.actor) != null ? 'headReferee' : 'desk';
    this.#write({ action: 'no', kind, id: open.id, who }, who);
    return done({ says: 'Nothing was changed.' });
  }

  #confirmLost(yes: Record<YesWho, Yes>): Reply {
    const lost = this.#lost()!;
    this.d.loss.log({ section: LOSS_SECTION, action: 'lost', losses: lost.losses, yes, byRole: 'admin' });
    return done({ decided: true, says: lost.matches.length > 0 ? `${andList(lost.matches)} ${lost.matches.length === 1 ? 'is' : 'are'} on record as lost.` : 'The loss is on record.' });
  }

  async #countAgain(d: ApiDeps, q: Question, yes: Record<YesWho, Yes>): Promise<Reply> {
    const { engine } = this.d;
    const plan = this.#plan(q.change!)!;
    const choice = this.choices().find((x) => x.key === q.change!.key && x.value === q.change!.value)!;
    // One line has the new number, the new points and both yeses, so a cut save never leaves half of it.
    engine.writeCrew(
      'desk.settings.applied',
      {
        changes: plan.changes,
        ...(plan.level ? { event: [{ key: 'event.tier', from: plan.level.from, to: plan.level.to }] } : {}),
        byRole: 'admin',
        reason: q.reason,
        recount: { says: choice.says, matches: plan.matches, moves: this.#moves(plan), yes },
      },
      'admin',
    );
    this.finish();
    return done({ decided: true, backup: await d.backupNow('commit'), says: 'The ranking points are counted again.' });
  }

  /** Writes what follows from a recount: in the same save as its line, or after a start that found only that line. */
  finish(): void {
    this.d.engine.catchUpRankings();
    this.d.setupChanged();
  }

  told(screens: boolean): Reply {
    const last = this.d.engine.state.scoring.recounts?.at(-1);
    if (!last) return no('Nothing was counted again.');
    if (screens) this.d.engine.writeCrew('desk.status.card', { kind: 'custom', message: 'Ranking points were counted again. Please check your new rank.', returnAt: null }, 'desk', undefined, 'public');
    if (!last.told) this.d.engine.writeDesk('desk.config.changed', { section: RECOUNT_TOLD, eventId: last.eventId, byRole: 'desk' }, 'desk');
    return done();
  }

  // -------------------------------------------------------------------------

  view(d: ApiDeps, c: Ctx): AgreeView {
    const crew = d.engine.crew;
    crew?.hearHead(c.actor);
    const questions: YesView[] = [];
    const lost = this.#lost();
    if (lost) {
      const what = lost.matches.length > 0 ? `These results are gone: ${andList(lost.matches)}.` : 'OpenArena does not know which results are missing.';
      questions.push({ kind: 'lostResults', id: lost.q.id, title: 'Are these results lost?', lines: [what, 'The matches stay without them, unless the desk enters them again.'], yes: this.#yes(lost.q) });
    }
    const { open: asked, no: noes } = this.#asks();
    const open = asked.get('recount');
    const yes = open ? this.#yes(open) : {};
    const plan = open?.change && Object.keys(yes).length > 0 ? this.#plan(open.change) : null;
    if (open && plan) {
      const choice = this.choices().find((x) => x.key === open.change!.key && x.value === open.change!.value)!;
      const moves = this.#moves(plan).length;
      const waits = this.recountWaits();
      const lines = [`${choice.says}.`, `Reason: ${open.reason}`, `Scores and winners stay. ${moves === 0 ? 'No team changes rank.' : `${moves} ${moves === 1 ? 'team changes' : 'teams change'} rank.`}`, this.#alliances(), waits].filter((x) => x !== null);
      questions.push({ kind: 'recount', id: open.id, title: 'Count the ranking again?', lines, yes, change: open.change!, reason: open.reason! });
    }
    return { questions, pinSet: d.crewAccess?.pinSet() ?? false, tablet: crew?.headTablet() ?? 'none', youAreHead: crew?.headField(c.actor) != null, no: Object.fromEntries(noes) };
  }
}

const ROLES: Role[] = ['desk', 'admin', 'official'];
const DESK: Role[] = ['desk', 'admin'];
const off = (): Reply => no('This OpenArena has no event to agree on.');

export const AGREE_API_ROUTES: readonly ApiRoute[] = [
  { method: 'GET', path: '/api/agree', roles: ROLES, loopbackOnly: false, says: 'What waits for the event lead and the head referee together.', handle: (d, c) => (d.yes ? done(d.yes.view(d, c)) : off()) },
  { method: 'POST', path: '/api/agree/yes', roles: ROLES, loopbackOnly: false, says: 'The yes of the event lead (admin code) or the head referee (PIN or own tablet).', handle: (d, c) => d.yes?.give(d, c) ?? off() },
  { method: 'POST', path: '/api/agree/no', roles: ROLES, loopbackOnly: false, says: 'Takes the yeses to one question back.', handle: (d, c) => d.yes?.refuse(d, c) ?? off() },
  { method: 'GET', path: '/api/recount', roles: ROLES, loopbackOnly: false, says: 'The ranking numbers that may go back to the official ones, with the ranks that change.', handle: (d) => (d.yes ? done(d.yes.recountView()) : off()) },
  {
    method: 'POST',
    path: '/api/recount/finish',
    roles: DESK,
    loopbackOnly: false,
    says: 'Saves the ranking of a recount again after a full disk.',
    handle: (d) => {
      if (!d.yes) return off();
      d.yes.finish();
      return done({ says: 'The ranking is saved.' });
    },
  },
  { method: 'POST', path: '/api/recount/told', roles: DESK, loopbackOnly: false, says: 'Records that the teams know of a recount, and may show a status card.', handle: (d, c) => d.yes?.told(c.body.screens === true) ?? off() },
];
