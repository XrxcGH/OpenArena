/**
 * What the core of a made-up event (scripts/simulator) never does, whoever asks and however they reach it. Such a core
 * is one started with OPENARENA_SIMULATION=1: nothing in an event folder, such as a name, makes it one.
 */

import type { RouteRule } from './routes.js';

const ROBOT = 'This is a simulation, so it never talks to a robot or a hub.';
const EVENTS = 'This is a simulation, so it has only this made-up event. Use the Events page of the OpenArena window.';

const REFUSED: Record<string, string> = {
  '/api/settings/network': 'This is a simulation, so it stays on this computer. No network is opened.',
  '/api/settings/second-desk': 'This is a simulation, so it stays on this computer. A second desk cannot join it.',
  '/api/settings/experimental': ROBOT,
  '/api/backup/location': 'This is a simulation, so it writes no backup. Its event is deleted when it ends.',
  '/api/backup/restore/check': 'This is a simulation, so it reads no backup of another event.',
  '/api/backup/restore': 'This is a simulation, so it reads no backup of another event.',
  '/api/events/new': EVENTS,
  '/api/events/open': EVENTS,
  '/api/events/close': EVENTS,
  '/api/events/delete': EVENTS,
  '/api/update/check': 'This is a simulation. Update OpenArena in the OpenArena window.',
};

/** Why a simulation refuses this request, or null. The stops always work. */
export function simulationRefusal(rule: RouteRule, path: string): string | null {
  if (rule.method !== 'POST') return null;
  if (path.startsWith('/api/robot/')) return rule.loopbackOnly && rule.secondDesk.may === 'stop' ? null : ROBOT;
  return REFUSED[path] ?? null;
}

/** In place of the robot's network socket. */
export const noRobotSocket = (): Promise<never> => Promise.reject(new Error(ROBOT));
