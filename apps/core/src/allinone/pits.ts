/**
 * The pit layout commands. Each checks the role and the event, plans the
 * change (packages/domain/src/allinone/pits.ts), and writes one private
 * event. They work in both field modes and all day, during matches too.
 */

import { randomBytes } from 'node:crypto';
import { canonicalize, type AnyEnvelope, type DeskPitsSet, type EnvelopeInput } from '@openarena/event-log';
import { PIT_REASONS, emptyPits, fillPits, lockPit, pitsView, placeInPit, planPitLayout, removeFromPit, says, shufflePits, swapPits, withdrawnTeams, type OpenArenaState, type PitPlan, type PitsSlice } from '@openarena/domain';
import { byOf, type Actor, type CommandResult, type Engine } from './engine.js';

export interface PitsDeps {
  append: (input: EnvelopeInput) => AnyEnvelope;
  state: () => OpenArenaState;
}

type Input = Record<string, unknown>;

const text = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
const flag = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);
/** The areas as text to compare. A page reads the closed cells row by row, whatever order they were closed in. */
const shapeOf = (areas: unknown): string =>
  canonicalize(Array.isArray(areas) ? areas.map((a) => ({ ...a, cells: (Array.isArray(a?.cells) ? (a.cells as unknown[]) : []).map((c) => canonicalize(c ?? null)).sort() })) : null);
/** The seed typed on the page, or a new one. */
const seedOf = (v: unknown): string => text(v).slice(0, 40) || randomBytes(6).toString('hex');

export class Pits {
  constructor(
    private readonly d: PitsDeps,
    private readonly e: Engine,
  ) {}

  get #slice(): PitsSlice {
    return this.d.state().pits ?? emptyPits();
  }

  #withdrawn(): string[] {
    return withdrawnTeams(this.d.state().schedule.edits);
  }

  /** The teams a draw gives a pit: the team list without withdrawn teams. */
  #drawTeams(): string[] {
    const out = new Set(this.#withdrawn());
    return this.d.state().teams.order.filter((t) => !out.has(t));
  }

  /** What a page needs to draw the layout. Private: desk and admin only. */
  view() {
    const state = this.d.state();
    return { pitList: state.event.settings?.pitList === true, reasons: PIT_REASONS, ...pitsView(this.#slice, state.teams.order, this.#withdrawn()) };
  }

  #run(actor: Actor, action: DeskPitsSet['action'], plan: () => PitPlan): CommandResult {
    if (!actor.roles.includes('admin')) return { ok: false, status: 403, says: says('auth.needRole') };
    if (!this.e.settings()) return { ok: false, status: 409, says: says('aio.eventNotSetUp') };
    const r = plan();
    if (!r.ok) return r;
    const byRole = byOf(actor, ['admin']);
    const data: DeskPitsSet = { action, areas: r.pits.areas, placements: r.pits.placements, seed: r.pits.seed, teams: r.teams, byRole };
    const ev = this.d.append({
      program: this.e.program(),
      eventKey: this.e.eventKey(),
      source: 'openarena',
      confidence: 'authoritative',
      visibility: 'private',
      type: 'desk.pits.set',
      data: data as unknown as Record<string, unknown>,
      by: byRole,
    });
    return { ok: true, events: [ev], says: r.says };
  }

  setLayout(actor: Actor, input: Input): CommandResult {
    // A page sends the areas it started from, so a layout typed earlier never replaces one saved since.
    if (input.from !== undefined && shapeOf(input.from) !== shapeOf(this.#slice.areas)) return { ok: false, status: 409, code: 'pitsChanged', says: 'Another desk changed the pit layout meanwhile. Look at it, then make your change again.' };
    const draw = input.randomize === true ? { teams: this.#drawTeams(), seed: seedOf(input.seed) } : undefined;
    const { byNumber } = this.d.state().teams;
    const typed = this.#drawTeams().flatMap((team) => (byNumber[team]?.pitLocation ? [{ team, pit: byNumber[team].pitLocation }] : []));
    return this.#run(actor, 'layout', () => planPitLayout(this.#slice, input.areas, { allowLosing: input.allowLosing === true, typed, ...(draw ? { draw } : {}) }));
  }

  shuffle(actor: Actor, input: Input): CommandResult {
    const fill = input.unplacedOnly === true;
    return this.#run(actor, fill ? 'fill' : 'shuffle', () => (fill ? fillPits : shufflePits)(this.#slice, this.#drawTeams(), seedOf(input.seed)));
  }

  place(actor: Actor, input: Input): CommandResult {
    const pit = text(input.pit);
    const lock = flag(input.lock);
    return this.#run(actor, 'place', () => {
      // Only a pit that was left out is drawn. An empty box on a page never moves a team at random.
      if (input.pit !== undefined && !pit) return { ok: false, status: 422, says: 'Choose a pit, or leave the pit out to get a random free one.' };
      return placeInPit(this.#slice, this.d.state().teams.order, { team: text(input.team), ...(pit ? { pit } : {}), ...(lock === undefined ? {} : { lock }), reason: input.reason, move: input.move === true }, seedOf(undefined));
    });
  }

  swap(actor: Actor, input: Input): CommandResult {
    const [first, second] = Array.isArray(input.teams) ? input.teams : [];
    return this.#run(actor, 'swap', () => swapPits(this.#slice, text(first), text(second), flag(input.lock) ?? true));
  }

  remove(actor: Actor, input: Input): CommandResult {
    return this.#run(actor, 'remove', () => removeFromPit(this.#slice, text(input.team)));
  }

  lock(actor: Actor, input: Input): CommandResult {
    const locked = input.locked !== false;
    return this.#run(actor, locked ? 'lock' : 'unlock', () => lockPit(this.#slice, text(input.team), locked, input.reason));
  }
}
