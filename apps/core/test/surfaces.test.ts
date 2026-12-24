import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MESSAGES, initialState } from '@openarena/domain';
import { publicState, publicTeams } from '../src/http.js';
import { publicSeason } from '../src/season.js';

const says = readFileSync(new URL('../../../surfaces/shared/says.js', import.meta.url), 'utf8');

describe('surface client lines', () => {
  it('match the message catalog word for word', () => {
    for (const id of ['surface.connecting', 'surface.reconnecting', 'surface.restarted', 'surface.noMatch'] as const) {
      expect(says).toContain(MESSAGES[id].what);
      expect(says).toContain(MESSAGES[id].todo);
    }
  });
});

describe('public season', () => {
  it('gives screens the side labels, periods, clock, and scoring fields', () => {
    const season = publicSeason('ftc', 'demo-fictional-ftc');
    expect(season.profile?.sides).toEqual([
      { id: 'red', label: 'Red' },
      { id: 'blue', label: 'Blue' },
    ]);
    expect(season.pack?.packId).toBe('demo-fictional-ftc');
    expect(season.pack?.periods.map((p) => p.id)).toEqual(['auto', 'transition', 'teleop']);
    expect(season.pack?.clockAxis.playSeconds).toBe(150);
    expect(season.pack?.scoringFields.find((f) => f.id === 'park')).toMatchObject({ scope: 'robot', kind: 'boolean', entry: 'endOfMatch' });
    // Game rules only: no rankings, cards, or schedule settings.
    expect(Object.keys(season.pack ?? {}).sort()).toEqual(['cards', 'clockAxis', 'fictional', 'gameName', 'goalShifts', 'packId', 'periods', 'pieces', 'rpGoals', 'scoringFields', 'sounds', 'stations']);
  });

  it('is empty for a program with no built-in pack', () => {
    expect(publicSeason('no-such-program')).toEqual({ pack: null, profile: null });
  });

  it('picks a pack by id when asked', () => {
    expect(publicSeason('ftc', 'demo-fictional-ftc').pack?.packId).toBe('demo-fictional-ftc');
    // An unknown id falls back to the program's default pack, the current season.
    expect(publicSeason('ftc', 'missing').pack?.packId).toBe('ftc-2026-27-biobuzz');
    expect(publicSeason('ftc').pack?.gameName).toBe('BIOBUZZ');
    expect(publicSeason('fictional').pack?.fictional).toBe(true);
  });
});

describe('public screen settings', () => {
  it('show the software credit until the host turns it off', () => {
    expect(publicState(initialState()).display).toEqual({ credit: true, theme: 'iris' });
    const settings = { name: 'Scrimmage', shortName: 'Scrim', programId: 'ftc', seasonPackId: 'x', fields: [] };
    const off = { ...initialState(), event: { settings: { ...settings, groundworkCredit: false } } } as never;
    expect(publicState(off).display).toEqual({ credit: false, theme: 'iris' });
    const on = { ...initialState(), event: { settings } } as never;
    expect(publicState(on).display).toEqual({ credit: true, theme: 'iris' });
  });

  it('use the Iris event theme unless the host picked Graphite', () => {
    const settings = { name: 'Scrimmage', shortName: 'Scrim', programId: 'ftc', seasonPackId: 'x', fields: [] };
    const graphite = { ...initialState(), event: { settings: { ...settings, eventTheme: 'graphite' } } } as never;
    expect(publicState(graphite).display).toEqual({ credit: true, theme: 'graphite' });
    const odd = { ...initialState(), event: { settings: { ...settings, eventTheme: 'purple' } } } as never;
    expect(publicState(odd).display?.theme).toBe('iris');
  });
});

describe('public team names', () => {
  it('are empty until a teams slice exists', () => {
    expect(publicTeams(initialState())).toEqual({});
    expect(publicState(initialState()).teams).toEqual({});
  });

  it('carry names only, never notes or places', () => {
    const team = { number: '99901', programId: 'ftc', displayName: 'Gearheads', shortName: 'Gears', pronunciation: 'gear heads', city: 'Somewhere', region: 'Region', pitLocation: 'A1', notes: 'private' };
    // Extra fields stand in for a slice that carried more than it should; none of them may leak.
    const state = { ...initialState(), teams: { byNumber: { '99901': team, '99902': { ...team, number: '99902', displayName: '', shortName: 'Bolts' }, '99903': { ...team, displayName: '', shortName: '' } }, order: ['99901', '99902', '99903'] } } as never;
    expect(publicTeams(state)).toEqual({ '99901': 'Gearheads', '99902': 'Bolts' });
    expect(JSON.stringify(publicState(state))).not.toMatch(/private|Somewhere|gear heads|A1/);
    expect(publicTeams({ ...initialState(), teams: { '99901': team } } as never)).toEqual({ '99901': 'Gearheads' });
  });
});
