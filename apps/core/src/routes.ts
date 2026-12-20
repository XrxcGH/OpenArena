/**
 * The route allowlist. The server answers only the routes in this table;
 * everything else is a 404 with a plain sentence. Each route names who may
 * use it. Until codes and sign-in land, any route above `viewer` is limited
 * to this computer (loopback), so nothing privileged is reachable on the LAN.
 */

import type { Role } from '@fieldside/domain';
import { API_ROUTES } from './allinone/api.js';

export interface RouteRule {
  method: 'GET' | 'POST';
  /** Path pattern: exact, or a prefix ending in `*`. */
  path: string;
  /** The least role that may use it. */
  role: Role;
  /** True when the route only answers requests from this computer. */
  loopbackOnly: boolean;
  says: string;
}

export const ROUTES: readonly RouteRule[] = [
  { method: 'GET', path: '/', role: 'viewer', loopbackOnly: false, says: 'Front page: the list of screens.' },
  { method: 'GET', path: '/s/*', role: 'viewer', loopbackOnly: false, says: 'Audience and venue surfaces.' },
  { method: 'GET', path: '/api/health', role: 'viewer', loopbackOnly: false, says: 'Whether the core is up.' },
  { method: 'GET', path: '/api/time', role: 'viewer', loopbackOnly: false, says: 'The core clock, for tablets to sync to.' },
  { method: 'GET', path: '/api/public-state', role: 'viewer', loopbackOnly: false, says: 'Public state for surfaces.' },
  { method: 'GET', path: '/api/feed', role: 'viewer', loopbackOnly: false, says: 'Public events after a sequence number.' },
  { method: 'GET', path: '/ws', role: 'viewer', loopbackOnly: false, says: 'Live public events.' },
  { method: 'GET', path: '/app/*', role: 'desk', loopbackOnly: true, says: 'The operator UI.' },
  { method: 'GET', path: '/api/state', role: 'desk', loopbackOnly: true, says: 'Full state for the operator UI.' },
  { method: 'GET', path: '/api/interfaces', role: 'admin', loopbackOnly: true, says: 'Network interfaces the wizard can bind.' },
  // All-in-one scoring, sign-in, codes, exports, and backups. Each names its roles in allinone/api.ts and checks the session itself.
  ...API_ROUTES.map((r) => ({ method: r.method, path: r.path, role: r.roles[0] ?? ('viewer' as const), loopbackOnly: r.loopbackOnly, says: r.says })),
];

export function matchRoute(method: string, path: string): RouteRule | null {
  for (const rule of ROUTES) {
    if (rule.method !== method) continue;
    if (rule.path.endsWith('*') ? path.startsWith(rule.path.slice(0, -1)) || path === rule.path.slice(0, -2) : path === rule.path) return rule;
  }
  return null;
}

export function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}
