/**
 * The pages of the crowd features in a real browser, for FRC and FTC: every line can be read, and nothing is cut off.
 * Set LAYOUT_SHOTS to a folder to keep a picture of each. Skipped only where no Chrome or Edge is installed.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crowdView, startingCrowd, type CrowdItem } from '@openarena/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { publicSeason } from '../../apps/core/src/season.js';
import type { MatchRecord, PublicState } from '../shared/model.js';
import { findBrowser, startDisplay, type Display, type Page } from './browser.js';
import { stateWith } from './fixtures.js';
import { textProblems } from './text-fit.js';

const MIN = 60_000;
const SIZES = [{ width: 1920, height: 1080 }, { width: 1366, height: 768 }];
const readPack = (id: string) => JSON.parse(readFileSync(new URL(`../../packages/schemas/data/packs/${id}.json`, import.meta.url), 'utf8'));
const team = (i: number) => String(25501 + i);
const TEAMS = 40;

interface Shot {
  state: PublicState;
  has: RegExp;
  page?: Page;
  query?: string;
  /** With the lost band up. */
  lost?: boolean;
}

/** Made when asked, so times are fresh. */
function shots(each: number): Record<string, () => Shot> {
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const rec = (n: number, state: string, from = 24, extra: Partial<MatchRecord> = {}): MatchRecord => ({
    match: { matchKey: `q${n}`, level: 'qualification', number: n, fieldId: '1', scheduledStart: iso(now + (n - from) * 7 * MIN), sides: ['red', 'blue'].map((id, s) => ({ id, teams: Array.from({ length: each }, (_, i) => team(((n % 6) * 2 + s) * each + i)) })) },
    state, isReplay: false, period: null, startedAt: null, ...extra,
  });
  const rows = Array.from({ length: TEAMS }, (_, i) => ({ rank: i + 1, team: team((i * 7) % TEAMS), matchesCounted: 6, wins: 5 - (i % 5), losses: i % 5, ties: 1, rankingScore: 4.5 - i / 10 }));
  const make = (records: MatchRecord[], { crowd = startingCrowd('offSeason'), item = null, live = {}, ...screens }: { crowd?: unknown; item?: Partial<CrowdItem> | null; live?: object; [more: string]: unknown } = {}, patch: Partial<PublicState> = {}) =>
    stateWith(records, {
      event: { name: 'Fern Hollow Scrimmage', fields: [{ fieldId: '1', label: 'Field 1' }] },
      teams: Object.fromEntries(Array.from({ length: TEAMS }, (_, i) => [team(i), ''])),
      rankings: { standings: { asOfMatch: 'q13', official: true, rows } as never },
      screens: { resultSec: 30, leadSec: null, results: [], again: [], ...screens, crowd: { ...crowdView(crowd, { teams: TEAMS, ranked: TEAMS }), item: item && ({ n: 1, starts: 0, from: now - 1000, until: now + 600_000, ...item } as CrowdItem), match: null, running: null, off: [], ...live } as never },
      ...patch,
    });
  const coming = [rec(13, 'posted', 24, { startedAt: iso(now - 20 * MIN) }), ...[25, 26, 27, 28, 29, 30].map((n) => rec(n, 'scheduled'))];
  const late = [25, 26, 27, 28].map((n) => rec(n, 'scheduled', 31));
  const lunch = { break: { kind: 'lunch', title: 'Lunch', from: now - 28 * MIN, to: now + 32 * MIN } };
  const auto = (base: string, more: object = {}, item: Partial<CrowdItem> | null = null) => {
    const show = { part: 'between', base, since: now, item: item && { n: 2, starts: 0, from: now - 1000, until: now + 600_000, ...item } };
    return { auto: { main: { '': show }, side: show, time: null, first: { what: 'match', day: 'tomorrow', at: now + 20 * 60 * MIN, about: false }, selectionAt: null, ...more } };
  };
  const best = (sides: number, climb = true) => ({ best: { day: { from: 0, to: 9e15 }, high: { score: 512, playoff: sides > 1, more: sides > 2 ? 2 : 0, sides: Array.from({ length: sides }, (_, i) => ({ matchKey: `q${25 + i}`, side: i % 2 ? 'blue' : 'red', teams: Array.from({ length: each }, (_, t) => team(t + i * 3)) })) }, climb: climb ? { team: team(8), from: 31, to: 4 } : null } });
  const only = (id: string) => ({ crowd: { on: { upNext: false, rankings: false, teamsNext: false, thanks: false, breakClock: true, [id]: true } } });
  return {
    'thanks': () => ({ state: make(coming, { item: { id: 'thanks', card: 'crew' } }), has: /THANK YOU[^]*FIELD CREW[^]*every reset/ }),
    'thanks, longest': () => ({ state: make(coming, { crowd: { on: { thanks: true }, thanks: [{ id: 'a', title: 'WWWWWWWWWWWWWWWWWWWW', line: 'Thank you for each and every long night' }] }, item: { id: 'thanks', card: 'a' } }), has: /W{20}/ }),
    'rankings': () => ({ state: make(coming, { item: { id: 'rankings' } }), has: /RANKINGS[^]*AFTER Q13[^]*W-L-T[^]*NEXT[^]*Q25/ }),
    'rankings, later': () => ({ state: make([], { item: { id: 'rankings', from: now - 25_000 } }), has: /RANKINGS[^]*40 TEAMS/ }),
    'up next shown': () => ({ state: make(coming, { item: { id: 'upNext' } }), has: /UP NEXT[^]*Q25/ }),
    'break shown': () => ({ state: make(coming, { ...lunch, item: { id: 'breakClock' } }), has: /LUNCH[^]*MATCHES START AT/ }),
    // A delay card stays in view under whatever the desk chose.
    ...Object.fromEntries(
      ([['thanks', { id: 'thanks', card: 'crew' }, /FIELD CREW/], ['up next', { id: 'upNext' }, /Q25[^]*Q26/], ['rankings', { id: 'rankings' }, /W-L-T[^]*Q25/], ['idle', { id: 'upNext' }, /Fern Hollow Scrimmage/]] as const).flatMap(([name, item, has]) =>
        [['delay', ''], ['long delay', 'The field needs a new part. We start again as soon as it is in.']].flatMap(([word, message]) =>
          // A browser waits longer and longer after each link that is cut, so only the longest line is seen with the lost band.
          (message && name !== 'idle' ? [false, true] : [false]).map((lost) => [`${name}, ${word}${lost ? ', lost' : ''}`, (): Shot => ({ state: make(name === 'idle' ? [] : coming, { item }, { alerts: { emergency: null, statusCard: { kind: 'technicalDelay', message, returnAt: message ? iso(now + 20 * MIN) : null } } as never }), lost, has: new RegExp(`(?=[^]*TECHNICAL DELAY)${lost ? '(?=[^]*(RECONNECTING|LAST UPDATED))' : ''}[^]*${has.source}`, 'i') })]),
        ),
      ),
    ),
    'result until the next match': () => ({ state: make([{ ...coming[0]!, postedAt: iso(now - 10 * MIN) }, coming[1]!], { untilNext: true, results: [{ matchKey: 'q13', from: now - 10 * MIN, until: now - 9 * MIN }] } as never, { results: { q13: { matchKey: 'q13', official: true, source: 'openarena', sides: [{ id: 'red', teams: [], score: 173 }, { id: 'blue', teams: [], score: 93 }], result: { winner: 'red', tie: false } } } as never }), has: /Q13|QUALIFICATION 13[^]*173/ }),
    'pages of rankings as before': () => ({ state: make([rec(13, 'posted')], { crowd: null }), has: /RANKINGS[^]*PAGE 1 OF 5/ }),
    'all off': () => ({ state: make(coming, { crowd: { on: { upNext: false, rankings: false } } }), has: /Fern Hollow Scrimmage/ }),
    'best of the day': () => ({ state: make(coming, { live: { ...best(1), ...auto('upNext', {}, { id: 'bestOfDay' }) } }), has: /BEST OF THE DAY[^]*HIGHEST SCORE[^]*512[^]*BIGGEST CLIMB[^]*25509/ }),
    'best of the day, a tie': () => ({ state: make(coming, { live: best(3), item: { id: 'bestOfDay' } }), has: /512[^]*AND 2 MORE/ }),
    'best of the day, a tie in a delay': () => ({ state: make(coming, { live: best(3), item: { id: 'bestOfDay' } }, { alerts: { emergency: null, statusCard: { kind: 'technicalDelay', message: 'The field needs a new part. We start again as soon as it is in.', returnAt: iso(now + 20 * MIN) } } as never }), has: /AND 2 MORE[^]*TECHNICAL DELAY/ }),
    'ceremony in a delay': () => ({ state: make(coming, { live: { ceremony: { starts: 0 } } }, { event: { name: 'The Fern Hollow Valley Autumn Robotics Scrimmage and Open House', fields: [{ fieldId: '1', label: 'Field 1' }] }, alerts: { emergency: null, statusCard: { kind: 'technicalDelay', message: '', returnAt: null } } } as never), has: /Open House[^]*TECHNICAL DELAY/ }),
    'best of the day, no climb': () => ({ state: make(coming, { live: best(1, false), item: { id: 'bestOfDay' } }), has: /^(?![^]*CLIMB)[^]*512/ }),
    'autopilot, up next about': () => ({ state: make(late, { live: auto('upNext', { time: { key: 'q25', at: now + 8 * MIN } }) }), has: /UP NEXT[^]*ABOUT/ }),
    'autopilot, times follow': () => ({ state: make(late, { live: auto('upNext', { time: { key: 'q25', at: null } }) }), has: /TIMES WILL FOLLOW/ }),
    'autopilot, before selection': () => ({ state: make([coming[0]!], { live: auto('rankings', { selectionAt: now + 12 * MIN }) }), has: /RANKINGS[^]*SELECTION IN 1/ }),
    'autopilot, selection soon': () => ({ state: make([coming[0]!], { live: auto('rankings', { selectionAt: now - MIN }) }), has: /SELECTION STARTS SOON/ }),
    'autopilot, evening': () => ({ state: make(coming, { live: auto('first') }), has: /Fern Hollow Scrimmage[^]*FIRST MATCH TOMORROW/ }),
    'autopilot, before the schedule': () => ({ state: make([], { live: auto('first', { first: { what: 'none', day: '', at: null, about: false } }) }), has: /SCHEDULE COMING/ }),
    'autopilot, about, with a delay': () => ({ state: make(coming, { live: auto('first', { main: { '': { part: 'morning', base: 'first', since: now, item: null } }, first: { what: 'match', day: 'today', at: now + 9 * MIN, about: true } }) }, { alerts: { emergency: null, statusCard: { kind: 'technicalDelay', message: 'The field is being fixed', returnAt: null } } as never }), has: /ABOUT[^]*FIRST MATCH TODAY[^]*DELAY/ }),
    'ceremony': () => ({ state: make(coming, { live: { ceremony: { starts: 0 } } }), has: /Fern Hollow Scrimmage/ }),
    'ceremony, a long name': () => ({ state: make(coming, { live: { ceremony: { starts: 0 } } }, { event: { name: 'The Fern Hollow Valley Autumn Robotics Scrimmage and Open House', fields: [{ fieldId: '1', label: 'Field 1' }] } }), has: /Open House/ }),
    'pit, best of the day': () => ({ state: make(coming, { live: { ...best(3), ...auto('board', {}, { id: 'bestOfDay' }) } }), page: 'pit', has: /BEST OF THE DAY[^]*512/ }),
    'pit, autopilot board': () => ({ state: make(coming, { live: auto('board') }), page: 'pit', has: /Q25[^]*RANK/ }),
    'pit, autopilot evening': () => ({ state: make(coming, { live: auto('first') }), page: 'pit', has: /FIRST MATCH TOMORROW/ }),
    'pit, teams': () => ({ state: make([rec(24, 'running', 24, { startedAt: iso(now - 30_000) }), ...coming.slice(1)], only('teamsNext')), page: 'pit', query: '&dwell=5', has: /EVERY TEAM'S NEXT MATCH\s*1 OF 2[^]*ON THE FIELD/ }),
    'pit, teams on a late day': () => ({ state: make(late, only('teamsNext')), page: 'pit', query: '&dwell=5', has: /EVERY TEAM'S NEXT MATCH[^]*MIN LATE[^]*ABOUT/ }),
    'pit, thanks': () => ({ state: make(coming, only('thanks')), page: 'pit', query: '&dwell=5', has: /THANK YOU/ }),
    'pit, no rankings': () => ({ state: make(coming, { crowd: { on: { rankings: false } } }), page: 'pit', has: /^(?![^]*RANK)[^]*Q25/ }),
    'pit, no next': () => ({ state: make(coming, { crowd: { on: { upNext: false } } }), page: 'pit', has: /^(?![^]*Q26)[^]*RANK/ }),
    'pit, thanks, the scorekeepers': () => ({ state: make(coming, { crowd: { on: { thanks: true }, thanks: [{ id: 'a', title: 'SCOREKEEPERS', line: 'Thank you for every count' }] }, live: auto('board', {}, { id: 'thanks' }) }), page: 'pit', has: /SCOREKEEPERS/ }),
    'pit, teams at a long name': () => ({ state: make(coming, only('teamsNext'), { event: { name: 'The Fern Hollow Valley Autumn Robotics Scrimmage and Open House', fields: [{ fieldId: '1', label: 'Field 1' }] } }), page: 'pit', query: '&dwell=5', has: /EVERY TEAM'S NEXT MATCH/ }),
    // The longest title of a fun match.
    'pit, a fun match that is not now': () => ({ state: make(coming, { fun: { title: 'Volunteers against teams', from: now, to: now + 10 * MIN, notNow: true } }), page: 'pit', has: /VOLUNTEERS AGAINST TEAMS: NOT NOW/ }),
    'pit, lunch': () => ({ state: make(coming, lunch), page: 'pit', has: /LUNCH[^]*ENDS AT/ }),
  };
}

const browser = findBrowser();

describe.skipIf(!browser)('the pages of the crowd features', () => {
  let page: Display;
  beforeAll(async () => {
    page = await startDisplay(browser!);
  }, 60_000);
  afterAll(() => page?.close(), 120_000);

  it('scrolls every team into view in one pass, to the last one', { timeout: 60_000 }, async () => {
    const pack = readPack('frc-2026-rebuilt');
    const { state } = shots(3)['rankings, later']!();
    await page.open({ state, season: publicSeason(pack.programId, 'frc-2026-rebuilt', [pack]) }, SIZES[0]!);
    // A pass that is as good as over, moving and by whole pages.
    for (const jump of [false, true]) {
      const { last, foot, top } = await page.run<{ last: number; foot: number; top: string }>(`import('/s/shared/crowd-panels.js').then(({ renderRoll }) => {
        const el = document.querySelector('#roll').cloneNode();
        document.querySelector('#roll-view').append(el);
        renderRoll(el, ${JSON.stringify(Array.from({ length: TEAMS }, (_, i) => ({ rank: i + 1, team: team(i), score: '1.00', record: '1-0-0' })))}, { from: 0, ms: 45000, now: 44000, jump: ${jump} });
        const box = el.querySelector('.box');
        const r = { last: box.querySelector('.rr:last-child').getBoundingClientRect().bottom, foot: box.getBoundingClientRect().bottom, top: el.querySelector('.top .tn').textContent };
        el.remove();
        return r;
      })`);
      expect(Math.abs(last - foot)).toBeLessThan(2);
      expect(top).toBe(team(0));
    }
  });

  for (const [program, each, id] of [['frc', 3, 'frc-2026-rebuilt'], ['ftc', 2, 'ftc-2026-27-biobuzz']] as const) {
    it(`can be read, ${program}`, { timeout: 300_000 }, async () => {
      const pack = readPack(id);
      const season = publicSeason(pack.programId, id, [pack]);
      const found: string[] = [];
      for (const name of Object.keys(shots(each))) {
        const shot = shots(each)[name]!();
        await page.open({ state: shot.state, season }, SIZES[0]!, shot.query ?? '', shot.page);
        // A page with a turn of its own comes after the first page of the pit.
        if (shot.query) await page.run(`new Promise((done, fail) => { const from = Date.now(); const look = () => (/EVERY TEAM|THANK YOU/.test(document.body.innerText) ? done() : Date.now() - from > 15000 ? fail(new Error('Its turn never came')) : setTimeout(look, 50)); look(); })`);
        // A pit screen can stand upright.
        for (const size of shot.page === 'pit' ? [...SIZES, { width: 1080, height: 1920 }] : SIZES) {
          await page.resize(size);
          const settle = () => page.run('new Promise((done) => setTimeout(done, 300))');
          // The item goes a moment after the band comes, so each size starts again, and once more where a slow computer missed that moment.
          for (let tries = 0; shot.lost && tries < 5; tries += 1) {
            await page.open({ state: shot.state, season }, size);
            await page.drop();
            await settle();
            if (shot.has.test(await page.run<string>('document.body.innerText'))) break;
          }
          if (!shot.lost) await settle();
          expect(await page.run('document.body.innerText'), name).toMatch(shot.has);
          const dir = process.env.LAYOUT_SHOTS;
          if (dir) {
            mkdirSync(dir, { recursive: true });
            writeFileSync(join(dir, `${program}-${name.replace(/[^a-z0-9]+/g, '-')}-${size.width}.png`), await page.screenshot());
          }
          // The rows of the rankings go up under the top 3.
          if (name.startsWith('pit, teams')) expect(await page.run('getComputedStyle(document.querySelector("#teams .when")).backgroundColor'), 'the time stands on the card itself').toBe('rgba(0, 0, 0, 0)');
          if (name.startsWith('rankings')) expect(await page.run('parseFloat(getComputedStyle(document.querySelector("#roll-foot")).fontSize) / innerWidth * 1920')).toBeGreaterThan(30);
          found.push(...(await textProblems(page)).filter((p) => !p.endsWith('is cut by #roll .box')).map((p) => `${name}, ${size.width}: ${p}`));
        }
      }
      expect(found).toEqual([]);
    });
  }
});
