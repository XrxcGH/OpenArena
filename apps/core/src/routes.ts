/**
 * The route allowlist. The server answers only the routes in this table;
 * everything else is a 404 with a plain sentence. Each route names the least
 * role that may use it. The OpenArena window on this computer is the desk;
 * another browser on this computer is the desk only when the admin trusts
 * browsers here. Devices on the network act by session, and loopbackOnly
 * routes answer only this computer, and the second desk where the row says so
 * (desk/second-desk.ts).
 */

import type { Role } from '@openarena/domain';
import { API_ROUTES } from './allinone/api.js';
import { secondMay, secondNever, secondPage, secondStops, type RouteReach } from './desk/second-desk.js';

/** `loopbackOnly` is true when the route only answers this computer. It then says what a second desk may do with it. */
export type RouteRule = {
  method: 'GET' | 'POST';
  /** Path pattern: exact, or a prefix ending in `*`. */
  path: string;
  /** The least role that may use it. */
  role: Role;
  says: string;
} & RouteReach;

const reachOf = (r: RouteReach): RouteReach => (r.loopbackOnly ? { loopbackOnly: true, secondDesk: r.secondDesk } : { loopbackOnly: false });

export const ROUTES: readonly RouteRule[] = [
  { method: 'GET', path: '/', role: 'viewer', loopbackOnly: false, says: 'Front page: the list of screens.' },
  { method: 'GET', path: '/s/*', role: 'viewer', loopbackOnly: false, says: 'Audience and venue surfaces.' },
  { method: 'GET', path: '/api/health', role: 'viewer', loopbackOnly: false, says: 'Whether the core is up.' },
  { method: 'GET', path: '/api/time', role: 'viewer', loopbackOnly: false, says: 'The core clock, for tablets to sync to.' },
  { method: 'GET', path: '/api/public-state', role: 'viewer', loopbackOnly: false, says: 'Public state for surfaces.' },
  { method: 'GET', path: '/api/feed', role: 'viewer', loopbackOnly: false, says: 'Public events after a sequence number.' },
  { method: 'GET', path: '/api/public-season', role: 'viewer', loopbackOnly: false, says: 'Side labels, periods, clock, and scoring fields of the season, for screens and tablets.' },
  { method: 'GET', path: '/ws', role: 'viewer', loopbackOnly: false, says: 'Live public events.' },
  { method: 'GET', path: '/app/*', role: 'desk', ...secondPage('The page itself holds nothing of the event, and it asks for the sign-in.'), says: 'The operator UI.' },
  { method: 'GET', path: '/api/state', role: 'desk', ...secondMay('The desk page is drawn from it.'), says: 'Full state for the operator UI.' },
  { method: 'GET', path: '/api/robot', role: 'fieldLead', ...secondNever('Robots are started only where the robot link is.'), says: 'Experimental robot control: the field lead panel.' },
  // The stops first: the first row that fits a request counts.
  { method: 'POST', path: '/api/robot/stop-all', role: 'viewer', ...secondStops('A stop never waits for a sign-in.'), says: 'Stop All: every robot and every running match.' },
  { method: 'POST', path: '/api/robot/disable', role: 'viewer', ...secondStops('A stop never waits for a sign-in.'), says: 'Disables the robot.' },
  { method: 'POST', path: '/api/robot/team-stop', role: 'viewer', ...secondStops('A stop never waits for a sign-in.'), says: 'The team STOP.' },
  { method: 'POST', path: '/api/robot/bench-abort', role: 'viewer', ...secondStops('A stop never waits for a sign-in.'), says: 'Stops a bench test.' },
  { method: 'POST', path: '/api/robot/setting', role: 'admin', ...secondMay('Turning robot control off only. The server refuses to turn it on from here (http.ts).'), says: 'Robot control for this event, on or off.' },
  { method: 'POST', path: '/api/robot/*', role: 'fieldLead', ...secondNever('Robots are started only where the robot link is.'), says: 'Every other experimental robot control action.' },
  { method: 'GET', path: '/api/interfaces', role: 'admin', ...secondNever('Networks and the port are set where the cable is.'), says: 'Network interfaces the wizard can bind.' },

  // Setup dashboard (apps/core/src/desk/api.ts). Admin routes also need an admin session; changes that
  // matter most (the admin code, the mode switch, the experimental switch) need the admin code typed again.
  { method: 'GET', path: '/api/desk', role: 'desk', ...secondMay('The desk page is drawn from it. It leaves folder paths out (info.ts).'), says: 'Setup, roles, network, and health for the operator UI.' },
  { method: 'GET', path: '/api/session', role: 'viewer', loopbackOnly: false, says: 'Which role this device is signed in as.' },
  { method: 'POST', path: '/api/session', role: 'viewer', loopbackOnly: false, says: 'Sign in as a role with the admin code (POST body only).' },
  { method: 'POST', path: '/api/session/end', role: 'viewer', loopbackOnly: false, says: 'Sign out.' },
  { method: 'POST', path: '/api/session/sign-in', role: 'viewer', loopbackOnly: false, says: 'Sign in as a role with the admin code; the scorer and referee tablets use this name.' },
  { method: 'POST', path: '/api/session/sign-out', role: 'viewer', loopbackOnly: false, says: 'Sign out; the scorer and referee tablets use this name.' },
  { method: 'POST', path: '/api/wizard/admin-code', role: 'admin', ...secondNever('The admin code is set only there.'), says: 'Wizard step 1: set the admin code, only while none is set.' },
  { method: 'POST', path: '/api/wizard/finish', role: 'admin', ...secondNever('The first setup ends with a restart of the core.'), says: 'Finish the first-run wizard.' },
  { method: 'POST', path: '/api/event/settings', role: 'admin', ...secondMay('Setup work that two desks share, with the admin sign-in.'), says: 'Save event settings.' },
  { method: 'GET', path: '/api/event/rules', role: 'desk', ...secondMay('The Event page reads it.'), says: 'Every setting of this event, with the official value and its lock.' },
  { method: 'POST', path: '/api/event/rules', role: 'admin', ...secondMay("Setup work, with the admin sign-in. The pick clock is the desk's."), says: 'Change settings of this event: match lengths, points, ranking bonuses, rests, and breaks.' },
  { method: 'POST', path: '/api/event/rules/fix', role: 'admin', ...secondMay('Asks for the admin code each time.'), says: 'Fix one locked setting before the first result, with the admin code typed again, a reason, and the head referee\'s yes.' },
  { method: 'POST', path: '/api/event/mode', role: 'admin', ...secondMay('Asks for the admin code each time.'), says: 'Switch the field system mode between matches.' },
  { method: 'POST', path: '/api/teams/import', role: 'admin', ...secondMay('Setup work, with the admin sign-in.'), says: 'Import teams from CSV.' },
  { method: 'POST', path: '/api/teams/save', role: 'admin', ...secondMay('Setup work, with the admin sign-in.'), says: 'Save the team list.' },
  { method: 'GET', path: '/api/events', role: 'desk', ...secondNever('Only for opening another event, and it names folders.'), says: 'Events on this computer, for the Events home.' },
  { method: 'POST', path: '/api/events/new', role: 'admin', ...secondNever('Opening another event stops this one for everybody.'), says: 'Makes a new event folder and opens it; the core restarts.' },
  { method: 'POST', path: '/api/events/open', role: 'admin', ...secondNever('Opening another event stops this one for everybody.'), says: 'Closes this event and opens another; the core restarts.' },
  { method: 'POST', path: '/api/events/close', role: 'admin', ...secondNever('Closing the event stops it for everybody.'), says: 'Closes this event and shows the Events home; the core restarts.' },
  { method: 'POST', path: '/api/events/delete', role: 'admin', ...secondNever('Nothing is deleted from afar.'), says: 'Deletes an event that is not open from this computer, with the admin code typed again. Backups are kept.' },
  { method: 'GET', path: '/api/events/details', role: 'admin', ...secondNever('Only for deleting an event, and it names folders.'), says: 'What deleting an event would lose, and its newest backup.' },
  { method: 'POST', path: '/api/core/restart', role: 'admin', ...secondNever('Somebody must be there when the core does not come back.'), says: 'Restarts the core between matches, from a browser on this computer.' },
  { method: 'POST', path: '/api/update/check', role: 'admin', ...secondNever('Updates run in the OpenArena window.'), says: 'Whether an admin may start an update of OpenArena now, or change how it updates. Changes nothing.' },
  { method: 'POST', path: '/api/codes/change', role: 'admin', ...secondNever('The admin code is changed only there.'), says: 'Change the admin code, with the current one typed again.' },
  { method: 'POST', path: '/api/codes/sign-out', role: 'admin', ...secondMay('Signs devices out, with the admin sign-in. It gives nobody a right.'), says: 'Sign out a session or every session of a role.' },
  { method: 'POST', path: '/api/codes/clear-lockouts', role: 'admin', ...secondMay('A tablet with a wrong code waits for this, with the admin sign-in.'), says: 'Clear device lockouts.' },
  { method: 'POST', path: '/api/settings/network', role: 'admin', ...secondNever('Networks and the port are set where the cable is.'), says: 'Pick the networks and port to serve on.' },
  { method: 'POST', path: '/api/settings/devices-set-up', role: 'desk', ...secondNever('Certificates are handled only there.'), says: 'Every device has the new certificate, so its notice goes.' },
  { method: 'POST', path: '/api/settings/desk-trust', role: 'admin', ...secondNever('It is about the browsers of that computer.'), says: 'Whether every browser on this computer acts as the desk, or only the OpenArena window.' },
  { method: 'POST', path: '/api/settings/second-desk', role: 'desk', ...secondNever('The door is opened and closed from inside.'), says: 'Turns the second desk on, with the admin code, or off, which signs every one out.' },
  { method: 'POST', path: '/api/settings/second-desk/end', role: 'desk', ...secondNever('The main desk decides who else is a desk.'), says: 'Signs one second desk out.' },
  { method: 'POST', path: '/api/settings/experimental', role: 'admin', ...secondMay('Turning robot control off only. The route refuses to turn it on from here.'), says: 'The experimental, unverified FTC robot control switch.' },
  { method: 'POST', path: '/api/emergency/raise', role: 'desk', loopbackOnly: false, says: 'Raise the emergency banner (any browser on this computer, or a desk session).' },
  { method: 'POST', path: '/api/emergency/clear', role: 'desk', loopbackOnly: false, says: 'Clear the emergency banner.' },
  { method: 'POST', path: '/api/status-card', role: 'desk', loopbackOnly: false, says: 'Show or clear a status card.' },
  { method: 'GET', path: '/api/crowd', role: 'desk', loopbackOnly: false, says: 'What the main screens show, and what may be shown on them now.' },
  { method: 'POST', path: '/api/crowd/show', role: 'desk', loopbackOnly: false, says: 'Put one crowd item on the main screen, until its end or the next match.' },
  { method: 'POST', path: '/api/crowd/keep', role: 'desk', loopbackOnly: false, says: 'Keep an item with no length of its own for longer.' },
  { method: 'POST', path: '/api/crowd/match', role: 'desk', loopbackOnly: false, says: 'Give a loaded match the main screen now.' },
  { method: 'POST', path: '/api/crowd/follow', role: 'desk', loopbackOnly: false, says: 'Choose which of two running matches a shared screen follows.' },
  { method: 'POST', path: '/api/crowd/normal', role: 'desk', loopbackOnly: false, says: 'Take every item away. The switches stay.' },
  { method: 'POST', path: '/api/crowd/find', role: 'desk', loopbackOnly: false, says: 'Each screen shows its own name for 10 seconds.' },
  { method: 'GET', path: '/api/crowd/strip', role: 'desk', loopbackOnly: false, says: 'What the main screen has now and what comes next, for the strip on every desk page.' },
  { method: 'POST', path: '/api/crowd/skip', role: 'desk', loopbackOnly: false, says: 'Take the item away, or let the next one wait for another turn.' },
  { method: 'POST', path: '/api/crowd/pin', role: 'desk', loopbackOnly: false, says: 'Keep what is on the main screen there, until the next match.' },
  { method: 'POST', path: '/api/crowd/unpin', role: 'desk', loopbackOnly: false, says: 'Let the pinned item go.' },
  { method: 'POST', path: '/api/event/crowd', role: 'desk', loopbackOnly: false, says: 'Change a switch, a card, a screen name, or a mark of the crowd features.' },
  { method: 'GET', path: '/cert/openarena-local-ca.cer', role: 'viewer', loopbackOnly: false, says: 'OpenArena\'s local certificate authority, for devices to install.' },

  // All-in-one scoring, sign-in, codes, exports, and backups. Each names its roles in allinone/api.ts and checks the session itself.
  ...API_ROUTES.map((r) => ({ method: r.method, path: r.path, role: r.roles[0] ?? ('viewer' as const), ...reachOf(r), says: r.says })),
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
