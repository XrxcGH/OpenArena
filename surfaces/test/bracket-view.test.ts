/** The bracket board: every format the packs carry has a box for every match, no two boxes touch, and each line leads where the format says. */
import { readFileSync, readdirSync } from 'node:fs';
import { bracketColumn } from '@openarena/domain';
import { describe, expect, it } from 'vitest';
import { BOX, bracketBoard } from '../shared/bracket-view.js';
import { stateWith } from './fixtures.js';

const DIR = new URL('../../packages/schemas/data/packs/', import.meta.url);
const formats = new Map<string, any>();
for (const f of readdirSync(DIR)) for (const p of (JSON.parse(readFileSync(new URL(f, DIR), 'utf8')).playoffFormats ?? [])) formats.set(`${p.id}, ${p.matches.length} matches`, p);

const ref = (r: any) => ('winnerOf' in r ? `Winner of playoff match ${r.winnerOf.slice(1)}` : 'loserOf' in r ? `Loser of playoff match ${r.loserOf.slice(1)}` : `Alliance ${r.seed}`);
const state = (format: any, patch: (s: any) => object = () => ({}), champion: number | null = null) => {
  const series = format.matches.map((m: any) => ({ seriesId: m.id, short: m.id, column: bracketColumn(format, m.id), red: m.red.seed ?? null, blue: m.blue.seed ?? null, redFrom: ref(m.red), blueFrom: ref(m.blue), status: 'waiting', scores: null, winner: null, decidedBy: null, matchKeys: [] })).map((s: any) => ({ ...s, ...patch(s) }));
  return stateWith([], { playoffs: { selection: { alliances: Array.from({ length: format.alliances }, (_, i) => ({ alliance: i + 1, lineup: [`9990${i + 1}`] })) }, bracket: { formatId: format.id, series, champion }, byMatch: {} } as never });
};

describe.each([...formats])('the bracket board: %s', (_, format) => {
  const board = bracketBoard(state(format));
  const finals = format.matches.filter((m: any) => bracketColumn(format, m.id) === 'finals').map((m: any) => m.id);

  it('has a box for every match and one for the finals, all apart and on the screen', () => {
    expect(board.boxes).toHaveLength(format.matches.length - finals.length + 1);
    for (const [i, a] of board.boxes.entries()) {
      expect(a.x).toBeGreaterThanOrEqual(0);
      expect(a.x + BOX.w).toBeLessThanOrEqual(1920);
      expect(a.y + BOX.h).toBeLessThanOrEqual(1080);
      // A title of 36 px stands over each box, with the frame of the next match, and clear space over that.
      for (const b of board.boxes.slice(i + 1)) expect(Math.abs(a.x - b.x) >= BOX.w || Math.abs(a.y - b.y) >= BOX.h * 2 + 44, `${a.id} and ${b.id}`).toBe(true);
    }
  });

  it('draws a line for every winner that goes on, and says where a loser comes from', () => {
    if (!format.id.startsWith('double')) return;
    expect(board.layout).not.toBeNull();
    const wanted = new Set(format.matches.flatMap((m: any) => [m.red, m.blue].flatMap((r: any) => ('winnerOf' in r && !finals.includes(r.winnerOf) ? [`${r.winnerOf} ${finals.includes(m.id) ? 'F' : m.id} ${r === m.red ? 'red' : 'blue'}`] : []))));
    expect(new Set(board.layout!.links.map((l) => l.join(' ')))).toEqual(wanted);
    for (const m of format.matches.filter((x: any) => !finals.includes(x.id))) {
      const losers = [m.red, m.blue].flatMap((r: any) => ('loserOf' in r ? [r.loserOf] : []));
      expect(board.layout!.drop[m.id] ?? '', m.id).toBe(losers.length ? `FROM ${losers.join(', ')}` : '');
    }
  });
});

describe('the bracket as it is played', () => {
  const format = [...formats.values()].find((f) => f.id === 'double-4' && f.matches.length === 7);

  it('says which match a side waits for, and marks a played match', () => {
    const { boxes, lines, cup } = bracketBoard(state(format, (s) => (s.seriesId === 'M1' ? { winner: 4, status: 'decided', decidedBy: 'tiebreak', scores: { red: 50, blue: 50 } } : {})));
    const box = (id: string) => boxes.find((b) => b.id === id)!;
    expect(box('M1')).toMatchObject({ note: 'TIE', red: { alliance: 1, lost: true }, blue: { alliance: 4, won: true }, scores: [{ red: 50, blue: 50, winner: 'blue' }] });
    expect(box('M4').red).toMatchObject({ alliance: null, from: 'WINNER M1' });
    expect(box('M3').red.from).toMatch(/^LOSER M/);
    expect(lines.filter((l) => l.tone === 'won')).toHaveLength(1);
    expect(cup).not.toBeNull();
  });

  it('names the champion only once the core has one', () => {
    const won = (s: any) => (s.column === 'finals' ? { red: 1, blue: 2, winner: s.seriesId === 'M6' || s.seriesId === 'F1' ? 1 : null, status: s.seriesId === 'M6' || s.seriesId === 'F1' ? 'decided' : 'notNeeded' } : {});
    expect(bracketBoard(state(format, won)).champion).toBeNull();
    expect(bracketBoard(state(format, won, 1))).toMatchObject({ champion: { alliance: 1, teams: ['99901'], side: 'red' }, cup: null });
  });
});
