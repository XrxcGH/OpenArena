/**
 * The front page: each scorer and station timer listed once, the field
 * timer once with no station, the static hints only as a fallback, and a
 * status line that goes back to the event when the link comes back.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FRONT_WORDS, frontLinks, frontStatus } from '../front/front-view.js';
import { SAYS } from '../shared/says.js';
import { stateWith } from './fixtures.js';

const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

const season = {
  profile: {
    sides: [
      { id: 'red', label: 'Red' },
      { id: 'blue', label: 'Blue' },
    ],
  },
  pack: {
    stations: ['red1', 'red2', 'blue1', 'blue2'],
    scoringFields: [
      { scope: 'side', entry: 'scorer' },
      { scope: 'field', entry: 'scorer' },
    ],
  },
};

describe('the front page links', () => {
  it('lists each scorer and each station timer once', () => {
    const links = frontLinks(season);
    expect(links.scorers.map((l) => [l.label, l.href])).toEqual([
      ['Red scorer', '/s/score/?station=red'],
      ['Blue scorer', '/s/score/?station=blue'],
      ['Field scorer', '/s/score/?station=field'],
    ]);
    expect(links.timers.map((l) => [l.label, l.href])).toEqual([
      ['Red 1 timer', '/s/timer/?station=red1'],
      ['Red 2 timer', '/s/timer/?station=red2'],
      ['Blue 1 timer', '/s/timer/?station=blue1'],
      ['Blue 2 timer', '/s/timer/?station=blue2'],
    ]);
    const all = [...links.screens, ...links.scorers, ...links.timers, links.referee].map((l) => l.href);
    expect(new Set(all).size).toBe(all.length);
  });

  it('lists no plain scorer link at an event with a crew (L14)', () => {
    expect(frontLinks(season, { cards: [] }).scorers).toEqual([]);
  });

  it('lists the field timer once, with no station, and keeps the head referee', () => {
    const links = frontLinks(season);
    expect(links.screens.filter((l) => l.href.startsWith('/s/timer/'))).toEqual([{ href: '/s/timer/', label: FRONT_WORDS.timer, note: FRONT_WORDS.timerNote }]);
    expect(JSON.stringify(links.screens)).not.toContain('?station');
    expect(links.referee).toMatchObject({ href: '/s/ref/', label: 'Head referee' });
  });

  it('gives each field its own display and timer links when the event has two, and one link when it has one', () => {
    const two = { event: { fields: [{ fieldId: '1', label: 'North field' }, { fieldId: 'b 2', label: '' }] } };
    const links = frontLinks(season, two);
    expect(links.screens.map((l) => [l.label, l.href])).toEqual([
      ['Audience display, North field', '/s/display/?field=1'],
      ['Audience display, Field b 2', '/s/display/?field=b%202'],
      ['Field timer, North field', '/s/timer/?field=1'],
      ['Field timer, Field b 2', '/s/timer/?field=b%202'],
      ['Pit display', '/s/pit/'],
      ['Test card', '/s/testcard/'],
    ]);
    expect(links.timers.slice(0, 2).map((l) => [l.label, l.href, l.field])).toEqual([
      ['Red 1 timer, North field', '/s/timer/?station=red1&field=1', '1'],
      ['Red 1 timer, Field b 2', '/s/timer/?station=red1&field=b%202', 'b 2'],
    ]);
    expect(links.timers).toHaveLength(8);
    expect(frontLinks(season, { event: { fields: two.event.fields.slice(0, 1) } })).toEqual(frontLinks(season));
  });

  it('lists no duplicate when a season repeats a side or a station, and no field scorer when the head referee enters field values', () => {
    const twice = { profile: { sides: [...season.profile.sides, { id: 'red', label: 'Red' }] }, pack: { stations: ['red1', 'red1'], scoringFields: [{ scope: 'field', entry: 'headReferee' }] } };
    const links = frontLinks(twice);
    expect(links.scorers.map((l) => l.label)).toEqual(['Red scorer', 'Blue scorer']);
    expect(links.timers.map((l) => l.label)).toEqual(['Red 1 timer']);
  });

  it('lists only the screens and the head referee with no season', () => {
    const links = frontLinks(null);
    expect(links.screens).toHaveLength(4);
    expect(links.scorers).toEqual([]);
    expect(links.timers).toEqual([]);
  });

  it('marks every static station hint as a fallback, so it never sits beside the season links', () => {
    const html = read('front/index.html');
    // Each list item sits on its own line: every line with a station hint carries the fallback mark.
    const hints = html.split('\n').filter((line) => line.includes('?station='));
    expect(hints.length).toBe(2);
    for (const line of hints) expect(line).toMatch(/<(li|span)\b[^>]*\bdata-fallback\b[^>]*>(?:(?!<\/(?:li|span)>).)*\?station=/);
    // The field timer link itself carries no station.
    expect(html).toMatch(/<a href="\/s\/timer\/">Field timer<\/a>/);
    expect(html).not.toMatch(/href="\/s\/timer\/\?station/);
  });
});

describe('the front page status line', () => {
  const state = stateWith([], { event: { name: 'Demo Regional' } });

  it('goes back to the event after reconnecting, with the same state', () => {
    expect(frontStatus(state, 'live')).toEqual({ icon: 'check', what: 'Event: Demo Regional', todo: '', event: 'Demo Regional' });
    expect(frontStatus(state, 'reconnecting')).toEqual({ icon: 'clock', ...SAYS.reconnecting, event: '' });
    expect(frontStatus(state, 'live').what).toBe('Event: Demo Regional');
  });

  it('says connecting before the first state, and uses the catalog line', () => {
    expect(frontStatus(null, 'connecting')).toEqual({ icon: 'clock', ...SAYS.connecting, event: '' });
    expect(frontStatus(null, 'live').what).toBe(SAYS.connecting.what);
    expect(frontStatus(state, 'connecting').what).toBe(SAYS.connecting.what);
  });

  it('says no event is open when this computer has none, and falls back to the event key for a name', () => {
    const none = stateWith([], { meta: { stream: null, lastSeq: 0, eventKey: null, program: null } });
    expect(frontStatus(none, 'live')).toEqual({ icon: 'bang', ...SAYS.noEvent, event: '' });
    expect(frontStatus(stateWith([]), 'live').what).toBe('Event: demo');
  });
});

describe('the front page files', () => {
  it('use no tablet.js, and keep the status line in the page script', () => {
    for (const file of ['front/front.js', 'front/front-view.js']) expect(read(file), file).not.toMatch(/tablet\.js/);
    const js = read('front/front.js');
    // The last state stays, and the line is set again on every link change: never only from a state reload.
    expect(js).toMatch(/onStatus:[\s\S]*showStatus\(\)/);
    expect(js).toContain("from '../shared/icons.js'");
  });

  it('draws the OpenArena mark and an inline icon, never a text glyph, on operator tokens', () => {
    const html = read('front/index.html');
    expect(html).toContain('/s/shared/brand/tokens.css');
    expect(html).toMatch(/class="front-mark"/);
    expect(html).not.toMatch(/[\u2713\u27f2\u2026\u2014\u2013]/);
    expect(html).not.toContain('data-glow');
    expect(read('front/front-view.js')).not.toMatch(/[\u2713\u27f2\u2014\u2013]/);
  });

  it('sets no text under 12 px', () => {
    for (const m of read('front/front.css').matchAll(/font-size:\s*(\d+)px/g)) expect(Number(m[1])).toBeGreaterThanOrEqual(12);
  });
});
