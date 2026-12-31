// @ts-check
/**
 * The playoff bracket as the board draws it: where each match box stands and
 * which line leads to which box, for the three double elimination formats.
 * Any other bracket (an old one, or best of three) is a plain grid of boxes.
 * Pure data; board.js draws it at 1920 by 1080.
 */

import { allianceTeams, matchOnField, upcomingMatches } from './model.js';

/**
 * @typedef {import('./model.js').PublicState} PublicState
 * @typedef {'red' | 'blue'} Bside
 * @typedef {{ x: number[], rounds: string[], at: Record<string, [col: number, y: number]>, links: Array<[string, string, Bside]>, drop: Record<string, string>, upper: [number, number] | null, lower: [number, number] | null }} BracketLayout
 * @typedef {{ alliance: number | null, teams: string[], from: string, won: boolean, lost: boolean, card: boolean }} BoxRow `card`: the alliance carries a yellow card into this match.
 * @typedef {{ id: string, name: string, x: number, y: number, note: string, scores: Array<{ name: string, red: number, blue: number, winner: Bside | null }>, next: boolean, champion: boolean, planned: boolean, more: string, red: BoxRow, blue: BoxRow }} BracketBox `planned`: it has a match, or is over. `more`: the final still to play, when the scores are of the ones before it.
 * @typedef {{ d: string, tone: 'wait' | 'won' | 'gold' }} BracketLine
 * @typedef {{ layout: BracketLayout | null, boxes: BracketBox[], lines: BracketLine[], champion: { alliance: number, teams: string[], side: Bside, x: number } | null, cup: number | null }} BracketBoard
 */

/** A box is this wide and each of its two rows this high. */
export const BOX = { w: 298, h: 52 };
/** The finals box: every final is one box. */
export const F = 'F';

/** Box places by format: the column, and the middle of the box. @type {Record<string, BracketLayout>} */
export const BRACKETS = {
  'double-8': {
    x: [24, 338, 652, 966, 1280, 1600],
    rounds: ['ROUND 1', 'ROUND 2', 'ROUND 3', 'ROUND 4', 'ROUND 5', 'FINALS'],
    at: { M1: [0, 212], M2: [0, 363], M3: [0, 514], M4: [0, 665], M7: [1, 288], M8: [1, 590], M11: [3, 439], M5: [1, 822], M6: [1, 976], M10: [2, 822], M9: [2, 976], M12: [3, 899], M13: [4, 899], [F]: [5, 690] },
    links: [['M1', 'M7', 'red'], ['M2', 'M7', 'blue'], ['M3', 'M8', 'red'], ['M4', 'M8', 'blue'], ['M7', 'M11', 'red'], ['M8', 'M11', 'blue'], ['M5', 'M10', 'blue'], ['M6', 'M9', 'blue'], ['M10', 'M12', 'red'], ['M9', 'M12', 'blue'], ['M12', 'M13', 'blue'], ['M11', F, 'red'], ['M13', F, 'blue']],
    drop: { M5: 'FROM M1, M2', M6: 'FROM M3, M4', M9: 'FROM M7', M10: 'FROM M8', M13: 'FROM M11' },
    upper: [652, 388],
    lower: [24, 842],
  },
  'double-6': {
    x: [24, 418, 812, 1206, 1600],
    rounds: ['ROUND 1', 'ROUND 2', 'ROUND 3', 'ROUND 4', 'FINALS'],
    at: { M1: [0, 330], M2: [0, 626], M3: [1, 290], M4: [1, 586], M7: [2, 438], M6: [1, 822], M5: [1, 976], M8: [2, 899], M9: [3, 899], [F]: [4, 690] },
    links: [['M1', 'M3', 'blue'], ['M2', 'M4', 'blue'], ['M3', 'M7', 'red'], ['M4', 'M7', 'blue'], ['M6', 'M8', 'red'], ['M5', 'M8', 'blue'], ['M8', 'M9', 'blue'], ['M7', F, 'red'], ['M9', F, 'blue']],
    drop: { M5: 'FROM M3, M2', M6: 'FROM M4, M1', M9: 'FROM M7' },
    upper: [1206, 210],
    lower: [24, 842],
  },
  'double-4': {
    x: [24, 549, 1075, 1600],
    rounds: ['ROUND 1', 'ROUND 2', 'ROUND 3', 'FINALS'],
    at: { M1: [0, 290], M2: [0, 586], M4: [1, 438], M3: [1, 899], M5: [2, 899], [F]: [3, 690] },
    links: [['M1', 'M4', 'red'], ['M2', 'M4', 'blue'], ['M3', 'M5', 'blue'], ['M4', F, 'red'], ['M5', F, 'blue']],
    drop: { M3: 'FROM M1, M2', M5: 'FROM M4' },
    upper: [1075, 210],
    lower: [24, 842],
  },
};

/** "WINNER M8" from the core's "Winner of match 8 (upper)". @param {string | undefined} from */
function fromWord(from) {
  const m = /^(winner|loser) of .*?(\d+)/i.exec(from ?? '');
  return m ? `${(m[1] ?? '').toUpperCase()} M${m[2]}` : (from ?? '').toUpperCase();
}

/**
 * The bracket now: each box with its alliances, scores, and what follows.
 * @param {PublicState} state
 * @returns {BracketBoard}
 */
export function bracketBoard(state) {
  const bracket = state.playoffs?.bracket;
  /** @type {any[]} */
  const series = (bracket?.series ?? []).filter((/** @type {any} */ s) => s.status !== 'notNeeded' || !/^OT/.test(s.seriesId));
  const finals = series.filter((s) => s.column === 'finals');
  const rest = series.filter((s) => s.column !== 'finals');
  const known = BRACKETS[bracket?.formatId];
  // Every match of this bracket has its place, or none has: a half drawn bracket would be wrong.
  const layout = known && finals.length && rest.length === Object.keys(known.at).length - 1 && rest.every((s) => known.at[s.seriesId]) ? known : null;

  const field = matchOnField(state);
  const nextKey = (field && field.state !== 'posted' && field.match.set !== undefined ? field : upcomingMatches(state).find((r) => r.match.set !== undefined))?.match.matchKey;
  const champion = typeof bracket?.champion === 'number' ? bracket.champion : null;

  /** @param {any} s @param {Bside} side @param {number | null} winner @returns {BoxRow} */
  const row = (s, side, winner) => {
    const n = typeof s?.[side] === 'number' ? s[side] : null;
    return { alliance: n, teams: allianceTeams(state, n), from: n === null ? fromWord(s?.[`${side}From`]) : '', won: winner !== null && winner === n, lost: winner !== null && winner !== n, card: winner === null && n !== null && Boolean(state.cards?.alliances[n]) };
  };
  /** @param {any} s @returns {BracketBox['scores'][number][]} */
  const scoreOf = (s) => (s.scores ? [{ name: s.short ?? s.seriesId, red: s.scores.red, blue: s.scores.blue, winner: s.winner === null || s.winner === undefined ? null : s.winner === s.red ? 'red' : 'blue' }] : []);

  /** @type {BracketBox[]} */
  const boxes = [];
  rest.forEach((s, i) => {
    const place = layout?.at[s.seriesId];
    const x = place ? (layout?.x[place[0]] ?? 0) : 24 + (i % 4) * 394;
    const y = place ? place[1] : 260 + Math.floor(i / 4) * 180;
    const winner = typeof s.winner === 'number' ? s.winner : null;
    boxes.push({
      id: s.seriesId,
      name: s.short ?? s.seriesId,
      x,
      y,
      note: winner === null ? (typeof s.red === 'number' ? (layout?.drop[s.seriesId] ?? '') : '') : s.decidedBy === 'tiebreak' ? 'TIE' : s.decidedBy === 'disqualification' ? 'DQ' : '',
      scores: scoreOf(s),
      next: s.matchKeys?.includes(nextKey) ?? false,
      champion: false,
      planned: winner !== null || Boolean(s.matchKeys?.length),
      more: '',
      red: row(s, 'red', winner),
      blue: row(s, 'blue', winner),
    });
  });
  if (finals.length) {
    const first = finals[0];
    const wins = (/** @type {number | null} */ n) => finals.filter((s) => typeof s.winner === 'number' && s.winner === n).length;
    const byWins = finals.filter((s) => !/^OT/.test(s.seriesId)).length >= 3;
    const place = layout?.at[F];
    const ties = finals.filter((s) => s.status === 'tied').length;
    const some = ties > 0 || finals.some((s) => s.scores);
    const left = finals.findIndex((s) => s.status !== 'tied' && typeof s.winner !== 'number');
    boxes.push({
      id: F,
      name: byWins ? 'FINALS' : 'FINAL',
      x: place ? (layout?.x[place[0]] ?? 0) : rest.length ? 1600 : 811,
      y: 690,
      note: ties ? `${ties} ${ties > 1 ? 'TIES' : 'TIE'}` : '',
      scores: !some ? [] : byWins ? [{ name: 'FINALS', red: wins(first.red), blue: wins(first.blue), winner: champion === null ? null : champion === first.red ? 'red' : 'blue' }] : finals.flatMap(scoreOf),
      next: champion === null && finals.some((s) => s.matchKeys?.includes(nextKey)),
      champion: champion !== null,
      planned: champion !== null || finals.some((s) => s.matchKeys?.length),
      more: champion === null && left > 0 && (ties > 0 || !byWins) ? (/^OT/.test(finals[left].seriesId) ? `OVERTIME ${finals[left].seriesId.slice(2)}` : `FINAL ${left + 1}`) : '',
      red: row(first, 'red', champion),
      blue: row(first, 'blue', champion),
    });
  }

  const box = (/** @type {string} */ id) => boxes.find((b) => b.id === id);
  /** @type {BracketLine[]} */
  const lines = (layout?.links ?? [])
    .flatMap(([from, to, side]) => {
      const a = box(from);
      const b = box(to);
      if (!a || !b) return [];
      const won = a.red.won ? 'red' : a.blue.won ? 'blue' : null;
      const y1 = a.y + (won === 'red' ? -BOX.h / 2 : won === 'blue' ? BOX.h / 2 : 0);
      const y2 = b.y + (side === 'red' ? -BOX.h / 2 : BOX.h / 2);
      const vx = b.x - (to === F ? 14 : 8);
      return [{ d: `M${a.x + BOX.w} ${y1}H${vx}V${y2}H${b.x}`, tone: /** @type {BracketLine['tone']} */ (won && champion !== null && a[won].alliance === champion ? 'gold' : won ? 'won' : 'wait') }];
    })
    .sort((p, q) => TONES.indexOf(p.tone) - TONES.indexOf(q.tone));
  const last = box(F);
  return {
    layout,
    boxes,
    lines,
    champion: champion !== null && last ? { alliance: champion, teams: allianceTeams(state, champion), side: last.red.alliance === champion ? 'red' : 'blue', x: last.x } : null,
    cup: champion === null && last && (layout || !rest.length) ? last.x : null,
  };
}

/** Gold lines go on top. @type {BracketLine['tone'][]} */
const TONES = ['wait', 'won', 'gold'];
