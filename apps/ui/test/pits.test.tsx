// The Pits page: the map, the layout form, and the printed sheet, rendered without a browser.
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PIT_REASONS, emptyPits, initialState, pitsView, placeInPit, planPitLayout, type DeskInfo, type PitPlan, type PitsSlice } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { areasOf, draftOf, draftPits, firstDraft, type PitsView } from '../src/lib/pits.js';
import { pitsPrintUrl, printPage, printRequest } from '../src/lib/printTab.js';
import { LayoutForm, MapControls, PitMaps, PitsPage, PrintSheet, nextArea } from '../src/pages/Pits.js';

const numbers = ['99901', '99902', '99903'];
const nameOf = (t: string) => ({ '99901': 'Fixture One' })[t] ?? '';
const ok = (p: PitPlan): PitsSlice => {
  if (!p.ok) throw new Error(p.says);
  return p.pits;
};
const view = (pits: PitsSlice, withdrawn: string[] = []): PitsView => ({ pitList: false, reasons: PIT_REASONS, ...pitsView(pits, numbers, withdrawn) });
const gym = { areaId: 'gym', name: 'Gym', rows: 2, columns: 3, cells: [{ row: 1, column: 2, use: 'blocked', label: 'Pillar' }, { row: 2, column: 3, use: 'reserved', label: 'Inspection' }] };
const layout = ok(planPitLayout(emptyPits(), [gym]));
const placed = ok(placeInPit(layout, numbers, { team: '99901', pit: 'B1', reason: 'powerOrAccess' }));
const html = (el: JSX.Element) => renderToString(el).replace(/<!-- -->/g, '');

describe('the pit map', () => {
  it('names every pit for a screen reader, with one tab stop', () => {
    const map = html(<PitMaps pits={view(placed)} nameOf={nameOf} onPick={() => {}} />);
    for (const label of ['Pit A1, free', 'Pit A2, not usable, Pillar', 'Pit B1, team 99901, locked', 'Pit B3, kept for Inspection']) expect(map).toContain(`aria-label="${label}"`);
    expect(map.match(/tabindex="0"/gi)).toHaveLength(1);
    expect(map).toContain('Fixture One');
    // A long name in Hebrew or Arabic is cut at its end, not at its start.
    expect(map).toContain('<span class="pit-name" dir="auto">Fixture One</span>');
    expect(map).toContain('<span class="pit-note" dir="auto">Inspection</span>');
  });

  it('has no buttons for someone who may only look', () => {
    expect(html(<PitMaps pits={view(placed)} nameOf={nameOf} />)).not.toContain('<button');
  });

  it('lists the teams that wait for a pit, and says how many pits are missing', () => {
    const controls = (v: PitsView) => html(<MapControls pits={v} busy={false} nameOf={nameOf} onOpen={() => {}} send={async () => true} />);
    const some = controls(view(placed, ['99903']));
    expect(some).toContain('2 teams, 4 pits, 3 free.');
    expect(some).toContain('99903 (withdrawn)');
    expect(some).toContain('Place only teams with no pit');
    expect(controls(view(ok(planPitLayout(emptyPits(), [{ name: 'Gym', rows: 1, columns: 2 }]))))).toContain('1 pit is missing.');
  });
});

describe('the printed pit map', () => {
  it('shows teams and pits, and never a lock or a reason', () => {
    const sheet = html(<PrintSheet pits={view(placed)} nameOf={nameOf} title="Shop" />);
    expect(sheet).toContain('Shop: pit map');
    expect(sheet).toContain('99901');
    expect(sheet).toContain('size: landscape');
    expect(sheet).not.toMatch(/<svg|Needs power|Lock/);
  });

  it('prints from a tab of its own', () => {
    const search = pitsPrintUrl().slice(pitsPrintUrl().indexOf('?'));
    expect(printPage(search)).toBe('pits');
    expect(printRequest(search)).toBeNull();
    expect(printPage('?print=join')).toBe('join');
    expect(printPage('?print=other')).toBeNull();
  });
});

describe('the layout form', () => {
  it('starts with a pit for each team', () => {
    for (const n of [0, 1, 12, 37, 60]) expect(draftPits([firstDraft(n)])).toBeGreaterThanOrEqual(n || 24);
  });

  it('sends back the layout it read, and drops only the closed cells outside a smaller one', () => {
    const drafts = view(layout).areas.map(draftOf);
    expect(ok(planPitLayout(layout, areasOf(drafts)))).toEqual(layout);
    const smaller = areasOf([{ ...drafts[0]!, rows: '1' }]);
    expect(smaller[0]!.cells).toEqual([gym.cells[0]]);
    // B3 is kept for Inspection, so the core asks first.
    expect(planPitLayout(layout, smaller)).toMatchObject({ ok: false, problems: ['B3, kept for Inspection, would be gone.'] });
    expect(planPitLayout(layout, smaller, { allowLosing: true }).ok).toBe(true);
  });

  it('gives a new area labels no other area has', () => {
    const one = firstDraft(12);
    const two = [one, nextArea([one])];
    const areas = [...two, nextArea(two)];
    expect(planPitLayout(emptyPits(), areasOf(areas)).ok).toBe(true);
    // An area taken out of the middle, and rows that pass Z.
    const gap = [areas[0]!, areas[2]!];
    expect(planPitLayout(emptyPits(), areasOf([...gap, nextArea(gap)])).ok).toBe(true);
    const long = [{ ...one, start: 'Y', rows: '3' }];
    expect(nextArea(long).start).toBe('AB');
    expect(planPitLayout(emptyPits(), areasOf([...long, nextArea(long)])).ok).toBe(true);
  });

  it('counts pits as you type, and never calls an empty box a layout', () => {
    const form = (rows: string) => html(<LayoutForm drafts={[{ ...firstDraft(0), rows, columns: '2' }]} teams={5} dirty made={false} busy={false} onChange={() => {}} onSave={() => {}} />);
    expect(form('2')).toContain('4 pits for 5 teams. That is 1 too few.');
    expect(form('')).toContain('Type the rows and columns.');
    expect(form('2.5')).not.toContain('NaN');
    expect(planPitLayout(emptyPits(), areasOf([{ ...firstDraft(0), rows: '' }])).ok).toBe(false);
  });
});

it('asks for the admin code without a session', () => {
  const value = { desk: { teams: [] } as unknown as DeskInfo, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false } as DeskContextValue;
  const page = html(
    <DeskContext.Provider value={value}>
      <PitsPage state={initialState()} />
    </DeskContext.Provider>,
  );
  expect(page).toContain('Sign in with the admin code to change the pits');
  expect(page).not.toMatch(/[\u2013\u2014]/);
});
