/**
 * The Events home's link to the core: the list of events on this computer and
 * the switch routes (open, new, close). A switch closes this event in the core;
 * the desktop app then restarts the core to open the next one.
 */

import { says, type EventDeleteDetails, type EventLibraryInfo, type EventSummary } from '@openarena/domain';
import { fetchDesk, post, type PostResult } from '../desk.js';
import { clearKept } from '../lib/kept.js';
import { readSignal } from '../lib/link.js';
import { withSignIn } from '../lib/signInAsk.js';
import { notify } from '../shell/toast.js';

export interface EventsList {
  events: EventSummary[];
  library: EventLibraryInfo | null;
}

/** The full list. It reads every event folder, so it is fetched when the home or a dialog opens, never on a poll. */
export async function fetchEvents(signal?: AbortSignal): Promise<EventsList> {
  const { status, body } = await withSignIn(async () => {
    const res = await fetch('/api/events', { cache: 'no-store', credentials: 'same-origin', signal: readSignal(signal) });
    const body = (await res.json()) as Partial<EventsList> & { signIn?: string };
    return { status: res.status, body, signIn: body.signIn };
  });
  if (status !== 200) throw new Error(`events ${status}`);
  return { events: body.events ?? [], library: body.library ?? null };
}

/** What deleting an event would lose, and its newest backup, for the delete dialog. */
export async function fetchDeleteDetails(id: string, signal?: AbortSignal): Promise<EventDeleteDetails> {
  const { status, body } = await withSignIn(async () => {
    const res = await fetch(`/api/events/details?id=${encodeURIComponent(id)}`, { cache: 'no-store', credentials: 'same-origin', signal: readSignal(signal) });
    const body = (await res.json()) as { details?: EventDeleteDetails; signIn?: string };
    return { status: res.status, body, signIn: body.signIn };
  });
  if (status !== 200 || !body.details) throw new Error(`event details ${status}`);
  return body.details;
}

export type SwitchKind = 'open' | 'new' | 'close';

export interface SwitchDone {
  robotStop: 'none' | 'confirmed' | 'unconfirmed';
  matchesAborted: string[];
  sessionsEnded: number;
  id: string | null;
  /** The event closed without a backup of its newest results: what to say. */
  backupMissing?: string;
}

/** Closes this event in the core (Stop All first) and names the next one. The caller restarts the core. */
export async function switchEvent(kind: SwitchKind, id?: string): Promise<PostResult<SwitchDone>> {
  const r = await post<SwitchDone>(`/api/events/${kind}`, kind === 'open' ? { id } : {});
  if (r.ok) clearKept();
  return r;
}

export interface DeleteDone {
  /** False when some files are still in use; the core removes them at a later start. */
  cleared: boolean;
  /** False when the event log took no line for it. */
  logged: boolean;
}

/** Deletes an event that is not open from this computer, with the admin code typed again. The core does not restart. onGone: it was already gone, so the list is old. */
export async function deleteEvent(id: string, adminCode: string, onGone: () => void): Promise<PostResult<DeleteDone>> {
  const r = await post<DeleteDone>('/api/events/delete', { id, confirm: true, adminCode });
  if (!r.ok && r.status === 404) onGone();
  return r;
}

/**
 * Restarts the core to open the next event. Not the shell's restartCore(): that one waits while a match clock
 * runs, and the switch has already aborted any running match, so the shell's view can be a second behind.
 */
export async function restartForSwitch(): Promise<boolean> {
  const bridge = typeof window === 'undefined' ? undefined : window.openarena?.desktop;
  if (bridge?.restartCore) {
    // An emergency since then kept this event open, so there is nothing to restart for.
    const desk = await fetchDesk().catch(() => null);
    if (desk?.library?.switchCalledOff) {
      notify(says('events.switchCalledOff'), 'err', 0);
      return false;
    }
    const r = await bridge.restartCore();
    if (!r.ok) notify(r.says, 'err', 0);
    return r.ok;
  }
  return restartFromBrowser();
}

const RESTART_WAIT_MS = 60_000;
const RESTART_POLL_MS = 1000;

/**
 * Restarts the core from a plain browser on this computer: asks the core, waits until the new one answers, then
 * loads the page again. A refusal, or a core that does not come back, stays on screen until it is closed.
 */
export async function restartFromBrowser(reload: () => void = () => window.location.reload(), waitMs = RESTART_WAIT_MS, restore = false): Promise<boolean> {
  const r = await post<{ startedAt: string }>('/api/core/restart', restore ? { restore } : {});
  if (!r.ok) {
    notify(r.says, 'err', 0);
    return false;
  }
  notify(says('core.restarting'), 'info');
  for (const until = Date.now() + waitMs; Date.now() < until; ) {
    await new Promise((done) => setTimeout(done, RESTART_POLL_MS));
    const next = await fetchDesk().catch(() => null);
    if (next && next.health.startedAt !== r.startedAt) {
      reload();
      return true;
    }
  }
  notify(says('core.restartLost'), 'err', 0);
  return false;
}
