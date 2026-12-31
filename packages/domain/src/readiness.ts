/**
 * The ready check: what to look at before the first match, one row each.
 * Pure, so the wizard's last step and the Overview card read the same
 * words. Display only: no core route reads it, and it never blocks a
 * start, Stop All, Emergency, Disable, or a team STOP.
 */

import type { FieldMode } from '@openarena/event-log';
import { WRONG_CODES_ALARM, wrongCodesSays, type ScreenSeen, type WrongCodesInfo } from './desk.js';
import { isPracticeMatch } from './match.js';
import { says } from './messages.js';
import type { MatchRecord, OpenArenaState } from './state.js';

export type ReadyTone = 'ok' | 'warn' | 'err' | 'wait' | 'note';
export type ReadyId = 'teams' | 'schedule' | 'network' | 'adminCode' | 'scorers' | 'screens' | 'backup' | 'robot' | 'fieldSystem' | 'eventLog' | 'wrongCodes';

export interface ReadyItem {
  id: ReadyId;
  label: string;
  tone: ReadyTone;
  says: string;
  /** The operator page that fixes it, or null. */
  page: string | null;
}

export interface ReadinessInput {
  /** The event runs linked to a field system, which this beta cannot read. */
  linked?: boolean;
  /** A made-up event of the simulator: it never opens a network and has no backup. */
  simulation?: boolean;
  teams: number;
  qualMatches: number;
  published: boolean;
  lan: { listening: string[]; pending: string[]; problem: string | null };
  /** The admin code is still the default. A note only: it never counts as something to check. */
  defaultCode: boolean;
  /** Wrong codes of the last 10 minutes; a row only from WRONG_CODES_ALARM on. */
  wrongCodes?: WrongCodesInfo | null;
  /** Scorer stations and whether a tablet is here; null before the core serves the network. */
  scorers: Array<{ label: string; here: boolean }> | null;
  /** The event has a referee crew, whose tablets join from the Crew page. */
  crew?: boolean;
  /** Open live feed sockets; null from an older core or before the network is served. */
  screens: Array<Pick<ScreenSeen, 'kind' | 'station' | 'sound'>> | null;
  /** Results the event log lost, or an event that was not compared with its backups. */
  logLoss?: { tone: 'err' | 'warn'; says: string } | null;
  backup: { label: string; isDefault?: boolean; sameDrive: boolean; lastOk: boolean | null } | null;
  /** offered is false for a program with no robot control (FRC), so that row never shows. */
  robot: { offered: boolean; setting: 'off' | 'test' | 'on' };
}

/** The desk's icon for each tone. */
export const READY_ICON: Record<ReadyTone, string> = { ok: 'check', warn: 'alert', err: 'x', wait: 'clock', note: 'info' };
export const READY_TONE_WORD: Record<ReadyTone, string> = { ok: 'OK', warn: 'Check', err: 'Problem', wait: 'Waiting', note: 'Note' };

const WAIT_NETWORK = 'Checked once OpenArena serves the network.';

/** 'Red', 'Red and Blue', 'Red, Blue, and Field'. */
export function andList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

const upFirst = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

const SCREEN_WORDS: Array<{ kind: ScreenSeen['kind']; one: string; many: string }> = [
  { kind: 'display', one: 'audience display', many: 'audience displays' },
  { kind: 'timer', one: 'field timer', many: 'field timers' },
  { kind: 'pit', one: 'pit display', many: 'pit displays' },
  { kind: 'testcard', one: 'test card', many: 'test cards' },
];

function teamsItem(i: ReadinessInput): ReadyItem {
  const base = { id: 'teams', label: 'Teams', page: 'teams' } as const;
  if (i.teams <= 0) return { ...base, tone: 'warn', says: 'No teams yet.' };
  return { ...base, tone: 'ok', says: i.teams === 1 ? '1 team.' : `${i.teams} teams.` };
}

function scheduleItem(i: ReadinessInput): ReadyItem {
  const base = { id: 'schedule', label: 'Schedule', page: 'schedule' } as const;
  if (!i.published) return { ...base, tone: 'warn', says: 'Not published yet. Practice matches work without one.' };
  return { ...base, tone: 'ok', says: `Published: ${i.qualMatches} qualification ${i.qualMatches === 1 ? 'match' : 'matches'}.` };
}

function networkItem(i: ReadinessInput): ReadyItem {
  const base = { id: 'network', label: 'Network', page: 'displays' } as const;
  if (i.simulation) return { ...base, tone: 'ok', says: 'This computer only. A simulation never opens a network.' };
  if (i.lan.problem) return { ...base, tone: 'err', says: i.lan.problem };
  if (i.lan.listening.length > 0) return { ...base, tone: 'ok', says: `Serving ${andList(i.lan.listening)}.` };
  if (i.lan.pending.length > 0) return { ...base, tone: 'wait', says: `Serves ${andList(i.lan.pending)} after Finish.` };
  return { ...base, tone: 'warn', says: 'This computer only. Tablets cannot join until you pick the event network.' };
}

/** The default code is fine on this computer alone. Once a network is served, anyone on it can type the code. */
function defaultCodeItem(i: ReadinessInput): ReadyItem {
  const served = i.lan.listening.length > 0 || i.lan.pending.length > 0;
  return { id: 'adminCode', label: 'Admin code', page: 'roles', tone: served ? 'warn' : 'note', says: says(served ? 'access.defaultCodeServed' : 'access.defaultCode') };
}

function scorersItem(i: ReadinessInput): ReadyItem {
  const base = { id: 'scorers', label: 'Scorer tablets', page: i.crew ? 'crew' : 'join' } as const;
  if (i.scorers === null) return { ...base, tone: 'wait', says: WAIT_NETWORK };
  if (i.scorers.length === 0) return { ...base, tone: 'wait', says: 'Pick a season pack to get scorer stations.' };
  const here = i.scorers.filter((s) => s.here).map((s) => s.label);
  const missing = i.scorers.filter((s) => !s.here).map((s) => s.label);
  if (missing.length === 0) return { ...base, tone: 'ok', says: `${andList(here)} here.` };
  if (here.length === 0) return { ...base, tone: 'warn', says: `None here yet. Waiting for ${andList(missing)}.` };
  return { ...base, tone: 'warn', says: `${andList(here)} here. Waiting for ${andList(missing)}.` };
}

function screensItem(i: ReadinessInput): ReadyItem {
  const base = { id: 'screens', label: 'Screens', page: 'join' } as const;
  if (i.screens === null) return { ...base, tone: 'wait', says: WAIT_NETWORK };
  const parts: string[] = [];
  for (const w of SCREEN_WORDS) {
    const n = i.screens.filter((s) => s.kind === w.kind).length;
    if (n === 1) parts.push(w.one);
    else if (n > 1) parts.push(`${n} ${w.many}`);
  }
  if (parts.length === 0) return { ...base, tone: 'warn', says: 'No screen is open yet. Open the audience display from Join codes.' };
  const ref = i.screens.some((s) => s.kind === 'ref') ? ' Head referee panel open.' : '';
  // A note only: a timer with its sound off never counts as something to check.
  const told = i.screens.filter((s) => s.kind === 'timer' && s.sound !== undefined);
  const on = told.filter((s) => s.sound).length;
  const sound = told.length === 0 ? '' : on === told.length ? ' Timer sound is on.' : on === 0 ? ' Timer sound is off. Tap the sound button on the timer.' : ` Sound is on at ${on} of ${told.length} timers.`;
  return { ...base, tone: 'ok', says: `${upFirst(andList(parts))}.${ref}${sound}` };
}

function backupItem(i: ReadinessInput): ReadyItem {
  const base = { id: 'backup', label: 'Backup', page: 'reports' } as const;
  if (i.simulation) return { ...base, tone: 'note', says: 'None. A simulation is deleted when it ends.' };
  const b = i.backup;
  if (b === null) return { ...base, tone: 'wait', says: 'Starts after setup, to a folder on this computer.' };
  if (b.lastOk === false) return { ...base, tone: 'err', says: 'The last backup failed. Open Reports and backup to see why.' };
  if (b.sameDrive || b.isDefault) return { ...base, tone: 'warn', says: 'On, but only on this computer. Choose a USB drive, so a copy survives if the laptop breaks.' };
  return { ...base, tone: 'ok', says: `On, to ${b.label}.` };
}

function robotItem(i: ReadinessInput): ReadyItem {
  const base = { id: 'robot', label: 'Robot control', page: 'robot' } as const;
  if (i.robot.setting === 'test') return { ...base, tone: 'warn', says: 'Test, adults only. Read the bench rules aloud before anything moves.' };
  if (i.robot.setting === 'on') return { ...base, tone: 'warn', says: 'On. Stop All stops every robot.' };
  return { ...base, tone: 'ok', says: 'Off. No robot gets commands from OpenArena.' };
}

/** The ready check rows, in order. The robot row is there only when the program offers robot control. */
export function readinessItems(i: ReadinessInput): ReadyItem[] {
  const items = [teamsItem(i), scheduleItem(i), networkItem(i), scorersItem(i), screensItem(i), backupItem(i)];
  if (i.robot.offered) items.push(robotItem(i));
  if (i.defaultCode) items.push(defaultCodeItem(i));
  if (i.wrongCodes && i.wrongCodes.count >= WRONG_CODES_ALARM) items.push({ id: 'wrongCodes', label: 'Wrong codes', page: 'roles', tone: 'warn', says: wrongCodesSays(i.wrongCodes) });
  if (i.linked) items.unshift({ id: 'fieldSystem', label: 'Field system', page: 'event', tone: 'warn', says: says('mode.noAdapter') });
  if (i.logLoss) items.unshift({ id: 'eventLog', label: 'Event log', page: 'reports', ...i.logLoss });
  return items;
}

/** One line over the list. Rows still waiting do not count. `started`: a match that counts has started, so the first match is no longer ahead. */
export function readinessHeadline(items: ReadyItem[], started = false): string {
  const n = items.filter((x) => x.tone === 'warn' || x.tone === 'err').length;
  if (n === 0) return started ? 'Nothing to check.' : 'Ready for the first match.';
  return `${n} ${n === 1 ? 'thing' : 'things'} to check${started ? '' : ' before the first match'}.`;
}

/** The next scheduled match to play: not practice, scheduled or waiting for a replay, and not on a field now. */
export function nextMatch(state: OpenArenaState): MatchRecord | null {
  const onField = new Set(Object.values(state.matches.onField).filter((k): k is string => k != null));
  for (const key of state.matches.order) {
    const r = state.matches.byKey[key];
    if (!r || isPracticeMatch(r.match) || onField.has(key)) continue;
    if (r.state === 'scheduled' || r.state === 'replayPending') return r;
  }
  return null;
}

/** `paceWords` of a match. Null for a playoff match in all-in-one mode: OpenArena made its time, so it is not late for a plan of the event's. */
export function matchPace(match: MatchRecord['match'], fieldMode: FieldMode | null, nowMs: number): string | null {
  if (fieldMode === 'allInOne' && (match.level === 'playoff' || match.level === 'final')) return null;
  return paceWords(match.scheduledStart, nowMs);
}

/** 'On time' within 2 minutes late (or early), otherwise '6 min behind' or '1 h 5 min behind'. */
export function paceWords(scheduledStart: string, nowMs: number): string {
  const at = Date.parse(scheduledStart);
  if (!Number.isFinite(at)) return 'On time';
  const late = Math.floor((nowMs - at) / 60_000);
  if (late <= 2) return 'On time';
  if (late < 60) return `${late} min behind`;
  const h = Math.floor(late / 60);
  const m = late % 60;
  return m === 0 ? `${h} h behind` : `${h} h ${m} min behind`;
}
