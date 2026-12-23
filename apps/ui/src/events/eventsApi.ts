/**
 * The Events home's link to the core: the list of events on this computer and
 * the switch routes (open, new, close). A switch closes this event in the core;
 * the desktop app then restarts the core to open the next one.
 */

import type { EventDeleteDetails, EventLibraryInfo, EventSummary } from '@openarena/domain';
import { post, type PostResult } from '../desk.js';
import { clearKept } from '../lib/kept.js';
import { withSignIn } from '../lib/signInAsk.js';
import { notify } from '../shell/toast.js';

export interface EventsList {
  events: EventSummary[];
  library: EventLibraryInfo | null;
}

/** The full list. It reads every event folder, so it is fetched when the home or a dialog opens, never on a poll. */
export async function fetchEvents(signal?: AbortSignal): Promise<EventsList> {
  const { status, body } = await withSignIn(async () => {
    const res = await fetch('/api/events', { cache: 'no-store', credentials: 'same-origin', ...(signal ? { signal } : {}) });
    const body = (await res.json()) as Partial<EventsList> & { signIn?: string };
    return { status: res.status, body, signIn: body.signIn };
  });
  if (status !== 200) throw new Error(`events ${status}`);
  return { events: body.events ?? [], library: body.library ?? null };
}

/** What deleting an event would lose, and its newest backup, for the delete dialog. */
export async function fetchDeleteDetails(id: string, signal?: AbortSignal): Promise<EventDeleteDetails> {
  const { status, body } = await withSignIn(async () => {
    const res = await fetch(`/api/events/details?id=${encodeURIComponent(id)}`, { cache: 'no-store', credentials: 'same-origin', ...(signal ? { signal } : {}) });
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
    await bridge.restartCore();
    return true;
  }
  notify('Stop the OpenArena core and start it again to open the event.', 'info');
  return false;
}
