/**
 * The join codes: one address per screen, station, and tablet role on the
 * event network. Pure, so the addresses are tested in Node. An address never
 * carries a code, a token, or a session: tablets ask for the admin code on
 * the tablet itself.
 */

export type JoinGroup = 'screens' | 'stations' | 'tablets';

export interface JoinTarget {
  id: string;
  group: JoinGroup;
  title: string;
  purpose: string;
  url: string;
  /** The root-relative path and query, such as '/s/score/?station=red', for opening it on this computer. */
  path: string;
}

/** "Red 1" for red1, like the surfaces' stationLabel. */
export function stationWords(station: string): string {
  const m = /^(.*?)(\d+)$/.exec(station);
  const side = m ? m[1]! : station;
  const word = side.charAt(0).toUpperCase() + side.slice(1);
  return m ? `${word} ${m[2]}` : word;
}

function pathOf(path: string, params: Array<[string, string | null]>): string {
  const q = params.filter((p): p is [string, string] => p[1] != null && p[1] !== '').map(([k, v]) => `${k}=${encodeURIComponent(v)}`);
  return `/${path}${q.length > 0 ? `?${q.join('&')}` : ''}`;
}

/** The address on one network and the root-relative path, from the same parts. */
function address(base: string, path: string, params: Array<[string, string | null]>): { url: string; path: string } {
  const root = base.endsWith('/') ? base : `${base}/`;
  const p = pathOf(path, params);
  return { url: `${root}${p.slice(1)}`, path: p };
}

/** The pack's sides from its driver stations: red1 and red2 give red. */
export function stationSides(stations: readonly string[]): string[] {
  return [...new Set(stations.map((s) => /^(.*?)\d*$/.exec(s)?.[1] || s))];
}

/**
 * Every join code for one network address, the pack's stations, and (with more
 * than one field) the field. `screenName` is what the host calls a screen for
 * the crowd, for the list on the desk. Scorer join codes name the event's scorer stations
 * (red, blue, and field when the pack has field-wide entries), never driver
 * stations; without a list they name one scorer per side.
 */
export function joinTargets(baseUrl: string, stations: readonly string[], fieldId: string | null, scorers?: readonly string[], screenName = ''): JoinTarget[] {
  const name: [string, string] = ['name', screenName.trim()];
  const field: [string, string | null] = ['field', fieldId];
  const out: JoinTarget[] = [
    { id: 'display', group: 'screens', title: 'Audience display', purpose: 'The match on a field, then rankings and the next match.', ...address(baseUrl, 's/display/', [field, name]) },
    { id: 'timer', group: 'screens', title: 'Field timer', purpose: 'The match clock for drive teams and referees.', ...address(baseUrl, 's/timer/', [field, name]) },
    { id: 'pit', group: 'screens', title: 'Pit display', purpose: 'The next matches, the rankings, and each team\'s next match.', ...address(baseUrl, 's/pit/', [name]) },
    { id: 'testcard', group: 'screens', title: 'Test card', purpose: 'Checks a display for cropping, stretching, color, and type size.', ...address(baseUrl, 's/testcard/', []) },
  ];
  for (const s of stations) {
    out.push({ id: `timer-${s}`, group: 'stations', title: `${stationWords(s)} timer`, purpose: `The match clock with ${stationWords(s)} in the corner.`, ...address(baseUrl, 's/timer/', [['station', s], field]) });
  }
  for (const s of scorers ?? stationSides(stations)) {
    out.push({ id: `score-${s}`, group: 'tablets', title: `${stationWords(s)} scorer`, purpose: 'Score entry for this station. Sign in with the admin code on the tablet.', ...address(baseUrl, 's/score/', [['station', s], field]) });
  }
  out.push({ id: 'ref', group: 'tablets', title: 'Head referee', purpose: 'Review and commit. Sign in with the admin code on the tablet.', ...address(baseUrl, 's/ref/', [field]) });
  return out;
}

export const JOIN_GROUPS: ReadonlyArray<{ group: JoinGroup; title: string }> = [
  { group: 'screens', title: 'Screens' },
  { group: 'stations', title: 'Station screens' },
  { group: 'tablets', title: 'Tablets' },
];
