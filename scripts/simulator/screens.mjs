// Every screen of the event, for the links and the wall. Add a row for a
// screen with a new address. A new folder in surfaces/ with a page of its own
// shows up by itself.

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const VENUE = [1920, 1080];
const TABLET = [1180, 820];
const DESK = [1440, 900];
const NOT_SCREENS = new Set(['shared', 'test', 'node_modules']);

/** `device`: whose sign-in the screen has. `big`: four places on the wall. `wall: false`: a link only. `hold`: seconds a result stays up, for a day with no waiting. */
export function screensOf({ surfacesDir, stations, referees = [], hold = null }) {
  const rows = [
    { id: 'audience', label: 'Audience', path: `/s/display/${hold === null ? '' : `?hold=${hold}`}`, device: 'screens', size: VENUE, big: true },
    { id: 'timer', label: 'Field timer', path: '/s/timer/', device: 'screens', size: VENUE },
    { id: 'pit', label: 'Pit', path: '/s/pit/', device: 'screens', size: VENUE },
    { id: 'desk', label: 'Desk', path: '/app/', device: 'desk', size: DESK },
    { id: 'ref', label: 'Head referee', path: '/s/ref/', device: 'ref', size: TABLET },
    ...stations.map((s) => ({ id: `score-${s.stationId}`, label: s.label, path: `/s/score/?station=${s.stationId}`, device: `score-${s.stationId.toLowerCase()}`, size: TABLET })),
    ...referees.map((r) => ({ id: `ref-${r.refereeId}`, label: r.label, path: '/s/ref/', device: `ref-${r.refereeId.toLowerCase()}`, size: TABLET })),
    { id: 'front', label: 'List of screens', path: '/', device: 'screens', size: TABLET, wall: false },
    { id: 'testcard', label: 'Test card', path: '/s/testcard/', device: 'screens', size: VENUE, wall: false },
  ];
  const known = new Set([...rows.map((r) => /^\/s\/([^/]+)/.exec(r.path)?.[1]), 'front', ...NOT_SCREENS]);
  for (const dir of existsSync(surfacesDir) ? readdirSync(surfacesDir) : []) {
    if (!known.has(dir) && existsSync(join(surfacesDir, dir, 'index.html'))) rows.push({ id: dir, label: `${dir[0].toUpperCase()}${dir.slice(1)}`, path: `/s/${dir}/`, device: 'screens', size: VENUE });
  }
  return rows.filter((r) => !r.path.startsWith('/s/') || existsSync(join(surfacesDir, r.path.split('/')[2], 'index.html')));
}
