import { describe, expect, it } from 'vitest';
import { joinTargets, stationSides, stationWords } from '../src/lib/joinTargets.js';
import { encodeQr } from '../src/lib/qr.js';

const STATIONS = ['red1', 'red2', 'blue1', 'blue2'];

describe('join codes', () => {
  it('build the same addresses with and without a trailing slash', () => {
    expect(joinTargets('https://10.0.0.2:8720/', STATIONS, null)).toEqual(joinTargets('https://10.0.0.2:8720', STATIONS, null));
  });

  it('give one station timer per pack station, one scorer per side, plus the screens and the head referee', () => {
    const t = joinTargets('https://10.0.0.2:8720/', STATIONS, null);
    expect(t.filter((x) => x.group === 'stations').map((x) => x.url)).toEqual(STATIONS.map((s) => `https://10.0.0.2:8720/s/timer/?station=${s}`));
    expect(t.filter((x) => x.group === 'tablets').map((x) => x.title)).toEqual(['Red scorer', 'Blue scorer', 'Head referee']);
    expect(t.find((x) => x.id === 'score-red')?.url).toBe('https://10.0.0.2:8720/s/score/?station=red');
    expect(t.find((x) => x.id === 'display')?.url).toBe('https://10.0.0.2:8720/s/display/');
    expect(t.find((x) => x.id === 'ref')?.url).toBe('https://10.0.0.2:8720/s/ref/');
    expect(t.find((x) => x.id === 'testcard')?.url).toBe('https://10.0.0.2:8720/s/testcard/');
  });

  it('add an encoded field to the field screens and tablets', () => {
    const t = joinTargets('https://10.0.0.2:8720/', ['red1'], 'A 2');
    expect(t.find((x) => x.id === 'score-red')?.url).toBe('https://10.0.0.2:8720/s/score/?station=red&field=A%202');
    expect(t.find((x) => x.id === 'display')?.url).toBe('https://10.0.0.2:8720/s/display/?field=A%202');
    expect(t.find((x) => x.id === 'pit')?.url).toBe('https://10.0.0.2:8720/s/pit/');
  });

  it('never put a code, a token, or a session in an address, and every address fits a QR code', () => {
    for (const x of joinTargets('https://192.168.100.200:65535/', ['red1', 'red2', 'red3', 'blue1', 'blue2', 'blue3'], 'field-12')) {
      expect(x.url).not.toMatch(/code|token|session/i);
      expect(() => encodeQr(x.url)).not.toThrow();
      expect(`${x.title} ${x.purpose}`).not.toMatch(/\u2014|\u2013/);
    }
  });

  it('name the scorer stations the core uses, never driver stations', () => {
    const t = joinTargets('https://10.0.0.2:8720/', STATIONS, null, ['red', 'blue', 'field']);
    expect(t.filter((x) => x.id.startsWith('score-')).map((x) => [x.title, x.url])).toEqual([
      ['Red scorer', 'https://10.0.0.2:8720/s/score/?station=red'],
      ['Blue scorer', 'https://10.0.0.2:8720/s/score/?station=blue'],
      ['Field scorer', 'https://10.0.0.2:8720/s/score/?station=field'],
    ]);
    expect(stationSides(['red1', 'red2', 'red3', 'blue1', 'blue2', 'blue3'])).toEqual(['red', 'blue']);
  });

  it('give each target a root-relative path that the address ends with', () => {
    for (const base of ['https://10.0.0.2:8720/', 'https://10.0.0.2:8720']) {
      const root = base.endsWith('/') ? base : `${base}/`;
      for (const x of joinTargets(base, STATIONS, 'A 2', ['red', 'blue', 'field'])) {
        expect(x.path.startsWith('/s/')).toBe(true);
        expect(x.url).toBe(root + x.path.slice(1));
      }
    }
    expect(joinTargets('/', STATIONS, null).find((x) => x.id === 'score-red')?.path).toBe('/s/score/?station=red');
  });

  it('names stations like the surfaces do', () => {
    expect(stationWords('red1')).toBe('Red 1');
    expect(stationWords('blue3')).toBe('Blue 3');
    expect(stationWords('field')).toBe('Field');
  });

  it('puts the name of a screen in the addresses of the crowd screens only', () => {
    const t = joinTargets('/', ['red1'], '2', ['red'], ' Gym 2 ');
    const path = (id: string) => t.find((x) => x.id === id)?.path;
    expect([path('display'), path('timer'), path('pit')]).toEqual(['/s/display/?field=2&name=Gym%202', '/s/timer/?field=2&name=Gym%202', '/s/pit/?name=Gym%202']);
    expect([path('score-red'), path('ref'), path('timer-red1')].join()).not.toContain('name');
  });
});
