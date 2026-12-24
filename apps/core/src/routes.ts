/**
 * The route allowlist. The server answers only the routes in this table;
 * everything else is a 404 with a plain sentence. Each route names the least
 * role that may use it. The OpenArena window on this computer is the desk;
 * another browser on this computer is the desk only when the admin trusts
 * browsers here. Devices on the network act by session, and loopbackOnly
 * routes answer only this computer.
 */

import type { Role } from '@openarena/domain';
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
  { method: 'GET', path: '/api/public-season', role: 'viewer', loopbackOnly: false, says: 'Side labels, periods, clock, and scoring fields of the season, for screens and tablets.' },
  { method: 'GET', path: '/ws', role: 'viewer', loopbackOnly: false, says: 'Live public events.' },
  { method: 'GET', path: '/app/*', role: 'desk', loopbackOnly: true, says: 'The operator UI.' },
  { method: 'GET', path: '/api/state', role: 'desk', loopbackOnly: true, says: 'Full state for the operator UI.' },
  { method: 'GET', path: '/api/robot', role: 'fieldLead', loopbackOnly: true, says: 'Experimental robot control: the field lead panel.' },
  { method: 'POST', path: '/api/robot/*', role: 'fieldLead', loopbackOnly: true, says: 'Experimental robot control actions, Stop All first.' },
  { method: 'GET', path: '/api/interfaces', role: 'admin', loopbackOnly: true, says: 'Network interfaces the wizard can bind.' },

  // Setup dashboard (apps/core/src/desk/api.ts). Admin routes also need an admin session; changes that
  // matter most (the admin code, the mode switch, the experimental switch) need the admin code typed again.
  { method: 'GET', path: '/api/desk', role: 'desk', loopbackOnly: true, says: 'Setup, roles, network, and health for the operator UI.' },
  { method: 'GET', path: '/api/session', role: 'viewer', loopbackOnly: false, says: 'Which role this device is signed in as.' },
  { method: 'POST', path: '/api/session', role: 'viewer', loopbackOnly: false, says: 'Sign in as a role with the admin code (POST body only).' },
  { method: 'POST', path: '/api/session/end', role: 'viewer', loopbackOnly: false, says: 'Sign out.' },
  { method: 'POST', path: '/api/session/sign-in', role: 'viewer', loopbackOnly: false, says: 'Sign in as a role with the admin code; the scorer and referee tablets use this name.' },
  { method: 'POST', path: '/api/session/sign-out', role: 'viewer', loopbackOnly: false, says: 'Sign out; the scorer and referee tablets use this name.' },
  { method: 'POST', path: '/api/wizard/admin-code', role: 'admin', loopbackOnly: true, says: 'Wizard step 1: set the admin code, only while none is set.' },
  { method: 'POST', path: '/api/wizard/finish', role: 'admin', loopbackOnly: true, says: 'Finish the first-run wizard.' },
  { method: 'POST', path: '/api/event/settings', role: 'admin', loopbackOnly: true, says: 'Save event settings.' },
  { method: 'GET', path: '/api/event/rules', role: 'desk', loopbackOnly: true, says: 'Every setting of this event, with the official value and its lock.' },
  { method: 'POST', path: '/api/event/rules', role: 'admin', loopbackOnly: true, says: 'Change settings of this event: match lengths, points, ranking bonuses, rests, and breaks.' },
  { method: 'POST', path: '/api/event/rules/fix', role: 'admin', loopbackOnly: true, says: 'Fix one locked setting before the first result, with the admin code typed again, a reason, and the head referee\'s yes.' },
  { method: 'POST', path: '/api/event/mode', role: 'admin', loopbackOnly: true, says: 'Switch the field system mode between matches.' },
  { method: 'POST', path: '/api/teams/import', role: 'admin', loopbackOnly: true, says: 'Import teams from CSV.' },
  { method: 'POST', path: '/api/teams/save', role: 'admin', loopbackOnly: true, says: 'Save the team list.' },
  { method: 'GET', path: '/api/events', role: 'desk', loopbackOnly: true, says: 'Events on this computer, for the Events home.' },
  { method: 'POST', path: '/api/events/new', role: 'admin', loopbackOnly: true, says: 'Makes a new event folder and opens it; the core restarts.' },
  { method: 'POST', path: '/api/events/open', role: 'admin', loopbackOnly: true, says: 'Closes this event and opens another; the core restarts.' },
  { method: 'POST', path: '/api/events/close', role: 'admin', loopbackOnly: true, says: 'Closes this event and shows the Events home; the core restarts.' },
  { method: 'POST', path: '/api/events/delete', role: 'admin', loopbackOnly: true, says: 'Deletes an event that is not open from this computer, with the admin code typed again. Backups are kept.' },
  { method: 'GET', path: '/api/events/details', role: 'admin', loopbackOnly: true, says: 'What deleting an event would lose, and its newest backup.' },
  { method: 'POST', path: '/api/core/restart', role: 'admin', loopbackOnly: true, says: 'Restarts the core between matches, from a browser on this computer.' },
  { method: 'POST', path: '/api/update/check', role: 'admin', loopbackOnly: true, says: 'Whether an admin may start an update of OpenArena now, or change how it updates. Changes nothing.' },
  { method: 'POST', path: '/api/codes/change', role: 'admin', loopbackOnly: true, says: 'Change the admin code, with the current one typed again.' },
  { method: 'POST', path: '/api/codes/sign-out', role: 'admin', loopbackOnly: true, says: 'Sign out a session or every session of a role.' },
  { method: 'POST', path: '/api/codes/clear-lockouts', role: 'admin', loopbackOnly: true, says: 'Clear device lockouts.' },
  { method: 'POST', path: '/api/settings/network', role: 'admin', loopbackOnly: true, says: 'Pick the networks and port to serve on.' },
  { method: 'POST', path: '/api/settings/devices-set-up', role: 'desk', loopbackOnly: true, says: 'Every device has the new certificate, so its notice goes.' },
  { method: 'POST', path: '/api/settings/desk-trust', role: 'admin', loopbackOnly: true, says: 'Whether every browser on this computer acts as the desk, or only the OpenArena window.' },
  { method: 'POST', path: '/api/settings/experimental', role: 'admin', loopbackOnly: true, says: 'The experimental, unverified FTC robot control switch.' },
  { method: 'POST', path: '/api/emergency/raise', role: 'desk', loopbackOnly: false, says: 'Raise the emergency banner (any browser on this computer, or a desk session).' },
  { method: 'POST', path: '/api/emergency/clear', role: 'desk', loopbackOnly: false, says: 'Clear the emergency banner.' },
  { method: 'POST', path: '/api/status-card', role: 'desk', loopbackOnly: false, says: 'Show or clear a status card.' },
  { method: 'GET', path: '/cert/openarena-local-ca.cer', role: 'viewer', loopbackOnly: false, says: 'OpenArena\'s local certificate authority, for devices to install.' },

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
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}
