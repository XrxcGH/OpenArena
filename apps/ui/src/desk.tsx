/**
 * The operator UI's link to the setup dashboard routes (apps/core/src/desk/api.ts):
 * GET /api/desk on a poll, one POST helper that turns every refusal into its
 * sentence, and a React context so pages read DeskInfo without a new prop.
 */

import { createContext, useContext } from 'react';
import type { DeskInfo, ScheduleDraft, ScheduleRequest } from '@fieldside/domain';
import { says } from '@fieldside/domain';

export async function fetchDesk(signal?: AbortSignal): Promise<DeskInfo> {
  const res = await fetch('/api/desk', { cache: 'no-store', credentials: 'same-origin', ...(signal ? { signal } : {}) });
  if (!res.ok) throw new Error(`desk ${res.status}`);
  return (await res.json()) as DeskInfo;
}

export type PostResult<T = Record<string, unknown>> = ({ ok: true } & T) | { ok: false; says: string; problems?: string[]; status: number };

/** POSTs JSON to a desk route. Codes go only in this body, never in the address. */
export async function post<T = Record<string, unknown>>(path: string, body: unknown): Promise<PostResult<T>> {
  try {
    const res = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || data.ok === false) {
      return { ok: false, status: res.status, says: typeof data.says === 'string' ? data.says : `Fieldside refused that (${res.status}).`, ...(Array.isArray(data.problems) ? { problems: data.problems as string[] } : {}) };
    }
    return { ...(data as T), ok: true } as PostResult<T>;
  } catch {
    return { ok: false, status: 0, says: 'Fieldside cannot reach its core right now. Try again in a moment.' };
  }
}

/**
 * Scheduling and scoring routes come from other lanes. Their calls are typed
 * against the domain package now, so the Schedule page is wired and only the
 * core route is missing; until then each answers with the "not built" sentence.
 */
export const pendingApi = {
  async generateSchedule(_request: ScheduleRequest): Promise<PostResult<{ draft: ScheduleDraft }>> {
    return notBuilt('/api/schedule/generate', _request);
  },
  async publishSchedule(draftId: string): Promise<PostResult> {
    return notBuilt('/api/schedule/publish', { draftId });
  },
};

async function notBuilt<T>(path: string, body: unknown): Promise<PostResult<T>> {
  const r = await post<T>(path, body);
  if (!r.ok && (r.status === 404 || r.status === 405)) return { ok: false, status: r.status, says: says('beta.notBuilt') };
  return r;
}

export interface DeskContextValue {
  desk: DeskInfo;
  /** Polls /api/desk again now (after a save). */
  refresh: () => Promise<void>;
  toast: (text: string, kind?: 'ok' | 'err' | 'info') => void;
  /** Asks the desktop app to restart the core; in a browser, says how. */
  restartCore: () => Promise<void>;
  /** Moves to another page. */
  go: (pageId: string) => void;
}

export const DeskContext = createContext<DeskContextValue | null>(null);

export function useDesk(): DeskContextValue {
  const v = useContext(DeskContext);
  if (!v) throw new Error('useDesk outside the desk shell');
  return v;
}
