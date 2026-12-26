/** One step that needs two people: the event lead with the admin code, and the head referee with their PIN or their own tablet. */

import type { RuleValue } from './settings/rules.js';

export type YesKind = 'recount' | 'lostResults';
export type YesWho = 'eventLead' | 'headReferee';

/** One person's yes. `device` is the short name of the device, never its cookie. */
export interface Yes {
  at: string;
  how: 'adminCode' | 'pin' | 'tablet';
  device: string;
}
export type Yeses = Partial<Record<YesWho, Yes>>;

/** A ranking number that goes back to the official one, or the event level that was meant. */
export interface RecountChange {
  key: string;
  value: RuleValue;
}

/** A yes stops counting after this, so an old one never meets a new one by surprise. */
export const YES_LIVE_MS = 30 * 60_000;
export const yesLives = (y: Yes | undefined, now: number): y is Yes => y !== undefined && Math.abs(now - Date.parse(y.at)) < YES_LIVE_MS;

/** A tap on a tablet is no second person when that very tablet also gave the event lead's yes. The PIN is: only the head referee knows it. */
export const sameHands = (lead: Yes, head: Yes): boolean => head.how === 'tablet' && head.device === lead.device;

export interface RankMove {
  team: string;
  from: number;
  to: number;
}

/** What the desk and the head referee's tablet show of one question (GET /api/agree). */
export interface YesView {
  kind: YesKind;
  id: string;
  title: string;
  lines: string[];
  /** Only yeses that still count. */
  yes: Yeses;
  change?: RecountChange;
  reason?: string;
}

export interface AgreeView {
  questions: YesView[];
  pinSet: boolean;
  /** The head referee's tablet: linked, without a link, or none at this event. */
  tablet: 'here' | 'away' | 'none';
  /** This device is that tablet. */
  youAreHead: boolean;
  /** The last no to each question that is still open. */
  no: Partial<Record<YesKind, { at: string; who: YesWho | 'desk' }>>;
}
