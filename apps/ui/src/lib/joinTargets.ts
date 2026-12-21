/**
 * The join codes: one address per screen, station, and tablet role on the
 * event network. Pure, so the addresses are tested in Node. An address never
 * carries a code, a token, or a session: tablets ask for their role code on
 * the tablet itself.
 */

export type JoinGroup = 'screens' | 'stations' | 'tablets';

export interface JoinTarget {
  id: string;
  group: JoinGroup;
  title: string;
  purpose: string;
  url: string;
}

/** "Red 1" for red1, like the surfaces' stationLabel. */
export function stationWords(station: string): string {
  const m = /^(.*?)(\d+)$/.exec(station);
  const side = m ? m[1]! : station;
  const word = side.charAt(0).toUpperCase() + side.slice(1);
  return m ? `${word} ${m[2]}` : word;
}

function address(base: string, path: string, params: Array<[string, string | null]>): string {
  const root = base.endsWith('/') ? base : `${base}/`;
  const q = params.filter((p): p is [string, string] => p[1] != null && p[1] !== '').map(([k, v]) => `${k}=${encodeURIComponent(v)}`);
  return `${root}${path}${q.length > 0 ? `?${q.join('&')}` : ''}`;
}

/** Every join code for one network address, the pack's stations, and (with more than one field) the field. */
export function joinTargets(baseUrl: string, stations: readonly string[], fieldId: string | null): JoinTarget[] {
  const field: [string, string | null] = ['field', fieldId];
  const out: JoinTarget[] = [
    { id: 'display', group: 'screens', title: 'Audience display', purpose: 'The match, then rankings and the next match.', url: address(baseUrl, 's/display/', [field]) },
    { id: 'timer', group: 'screens', title: 'Field timer', purpose: 'The match clock for drivers and referees.', url: address(baseUrl, 's/timer/', [field]) },
    { id: 'pit', group: 'screens', title: 'Pit display', purpose: 'Next matches and rankings for the pits.', url: address(baseUrl, 's/pit/', []) },
    { id: 'testcard', group: 'screens', title: 'Test card', purpose: 'Checks a screen for cropping, stretching, and color.', url: address(baseUrl, 's/testcard/', []) },
  ];
  for (const s of stations) {
    out.push({ id: `timer-${s}`, group: 'stations', title: `Field timer, ${stationWords(s)}`, purpose: `The match clock with ${stationWords(s)} in the corner.`, url: address(baseUrl, 's/timer/', [['station', s], field]) });
  }
  for (const s of stations) {
    out.push({ id: `score-${s}`, group: 'tablets', title: `Scorer, ${stationWords(s)}`, purpose: 'Asks for the scorer code on the tablet. Codes never go in a join code.', url: address(baseUrl, 's/score/', [['station', s], field]) });
  }
  out.push({ id: 'ref', group: 'tablets', title: 'Head referee', purpose: 'Asks for the head referee code on the tablet.', url: address(baseUrl, 's/ref/', [field]) });
  return out;
}

export const JOIN_GROUPS: ReadonlyArray<{ group: JoinGroup; title: string }> = [
  { group: 'screens', title: 'Screens' },
  { group: 'stations', title: 'Station screens' },
  { group: 'tablets', title: 'Tablets' },
];
