/**
 * The ready check's live parts, spliced into API_ROUTES (allinone/api.ts):
 * which scorer tablets are here and where backups go. Display only: no
 * route reads the ready check, and it never blocks a start, Stop All,
 * Emergency, Disable, or a team STOP.
 */

import { secondMay } from '../desk/second-desk.js';
import type { ApiRoute } from './api.js';
import { sameDrive } from './backup.js';
import { PRESENCE_WINDOW_MS } from './engine.js';

type Deps = Parameters<ApiRoute['handle']>[0];
type Reply = Awaited<ReturnType<ApiRoute['handle']>>;

function readiness(d: Deps): Reply {
  const e = d.engine;
  const now = d.now();
  const t = d.backups.target();
  const ops = e.state.ops;
  return {
    status: 200,
    body: {
      ok: true,
      // A referee's tablet is known by its seat, not by the place it scores.
      stations: e.crew?.tablets() ?? e.stations().map((s) => {
        const lastSeenMsAgo = e.presence.has(s.stationId) ? now - e.presence.get(s.stationId)! : null;
        return { stationId: s.stationId, label: s.label, here: lastSeenMsAgo !== null && lastSeenMsAgo <= PRESENCE_WINDOW_MS, lastSeenMsAgo };
      }),
      backup: t
        ? { label: t.label, isDefault: t.isDefault, sameDrive: sameDrive(t.path, d.folder.root), lastOk: ops.lastBackup ? ops.lastBackup.ok : null, lastAt: ops.lastBackup?.at ?? null }
        : null,
    },
  };
}

export const READINESS_API_ROUTES: ApiRoute[] = [
  { method: 'GET', path: '/api/readiness', roles: ['desk', 'admin', 'official'], ...secondMay('The Overview page reads it.'), says: 'What the Overview ready check needs: scorer tablets seen and the backup.', handle: readiness },
];
