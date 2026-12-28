/** What the strip of the autopilot says and offers, apart from how it looks. */

import { crowdFeature, type CrowdStrip } from '@openarena/domain';
import { clock } from './words.js';

const MIN = 60_000;
/** A mark that stands this long is asked about once. */
export const ASK_AFTER_MS = 10 * MIN;
/** About as long as a ceremony takes. */
export const CEREMONY_MS = 20 * MIN;
/** Before a ceremony the desk is told about a match that is due this soon. */
export const DUE_MS = 10 * MIN;

/** The base pictures of the autopilot. */
export const BASES: Record<string, string> = { upNext: 'UP NEXT', breakClock: 'BREAK COUNTDOWN', rankings: 'SCROLLING RANKINGS', bracket: 'PLAYOFFS', champion: 'CHAMPIONS', first: 'FIRST MATCH', event: 'EVENT NAME' };
const KINDS: Record<string, string> = { selection: 'ALLIANCE SELECTION', ceremony: 'CEREMONY', break: 'BREAK COUNTDOWN', card: 'DELAY CARD' };

export function onWords({ on }: CrowdStrip): string {
  if (on.id) return crowdFeature(on.id)!.name;
  if (on.kind === 'turns') return on.base ? (BASES[on.base] ?? '') : 'PAGES IN TURN';
  if (!on.match) return KINDS[on.kind] ?? '';
  return on.kind === 'result' ? `RESULT OF ${on.match}` : on.kind === 'again' ? `${on.match} PLAYED AGAIN` : on.match;
}

export type StripPress = 'resume' | 'release' | 'pause' | 'skip' | 'match' | 'endCeremony' | 'delay' | 'on' | 'keep';
export interface StripView {
  /** What the screens have, with its seconds. */
  on: string;
  says: string;
  tone: 'calm' | 'warn';
  buttons: Array<{ id: StripPress; name: string; go?: true }>;
}

/** `kept`: the marks the desk was asked about and kept, by when each was set. */
export function stripView(s: CrowdStrip, at: number, kept: ReadonlySet<number>): StripView {
  const left = s.on.until === null ? '' : ` ${clock(Math.ceil((s.on.until - at) / 1000))}`;
  const on = `${onWords(s)}${left}`;
  if (s.busy) return { on, says: '', tone: 'calm', buttons: [] };
  const min = (from: number) => `${Math.max(0, Math.floor((at - from) / MIN))} MIN`;
  const old = (from: number | null, ms: number): from is number => from !== null && at - from >= ms && !kept.has(from);
  const say = (says: string, buttons: StripView['buttons'], tone: StripView['tone'] = 'warn'): StripView => ({ on, says, tone, buttons });
  const match: StripView['buttons'] = s.waits ? [{ id: 'match', name: `SHOW ${s.waits.name}` }] : [];

  if (s.ceremony !== null) return say(old(s.ceremony, CEREMONY_MS) ? 'CEREMONY OVER?' : `CEREMONY ${min(s.ceremony)}`, [{ id: 'endCeremony', name: 'END CEREMONY', go: true }]);
  if (s.hold) return say('EVENT ON HOLD', match);
  if (s.held !== null) return say(old(s.held, ASK_AFTER_MS) ? `HELD ${min(s.held)}. RELEASE?` : `HELD ${min(s.held)}`, [...(old(s.held, ASK_AFTER_MS) ? [{ id: 'keep' as const, name: 'KEEP' }] : match), { id: 'release', name: 'RELEASE', go: true }]);
  if (s.failed) return say('AUTOPILOT STOPPED', [{ id: 'on', name: 'TURN ON AGAIN', go: true }]);
  if (!s.autopilot) return say('AUTOPILOT OFF', [...match, { id: 'on', name: 'TURN ON' }], 'calm');
  if (s.paused !== null) {
    const ask = old(s.paused, ASK_AFTER_MS);
    return say(s.clock ? 'CHECK THE CLOCK' : `PAUSED ${min(s.paused)}${ask ? '. GO ON?' : ''}`, [...(ask ? [{ id: 'keep' as const, name: 'KEEP' }] : match), { id: 'resume', name: 'RESUME', go: true }]);
  }
  const pause = { id: 'pause' as const, name: 'PAUSE SCREENS' };
  if (s.late) return say(`${s.late.name} IS ${s.late.min} MIN LATE`, [{ id: 'delay', name: 'RAISE DELAY CARD' }, pause]);
  if (s.normalUntil !== null) return say(`AUTOPILOT RETURNS IN ${clock(Math.ceil((s.normalUntil - at) / 1000))}`, [...match, pause], 'calm');
  if (s.waits) return say(s.waits.sec === null ? `${s.waits.name} WAITS` : `${s.waits.name} ON SCREEN IN ${clock(s.waits.sec)}`, [...match, pause], 'calm');
  const then = s.then ? `THEN: ${crowdFeature(s.then.id)!.name}${s.then.at > at ? ` IN ${clock(Math.ceil((s.then.at - at) / 1000))}` : ''}` : '';
  return say(then, [...(s.on.id || s.then ? [{ id: 'skip' as const, name: 'SKIP' }] : []), pause], 'calm');
}

/** Whether a page has the strip: every page while the autopilot does something, and the CROWD page always. */
export const stripOn = (s: CrowdStrip, page: string): boolean => page === 'crowd' || s.autopilot || s.held !== null || s.ceremony !== null;
