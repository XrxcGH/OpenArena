import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { initialState, type DeskInfo, type MatchRecord, type OpenArenaState } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { PAGES } from '../src/pages/index.js';
import { RobotsLeft } from '../src/pages/allinone/Fun.js';
import { BenchControls, fieldMatches } from '../src/pages/Robot.js';
import { PracticeDialog } from '../src/pages/allinone/Practice.js';

const SETTINGS = {
  eventKey: 'shop-practice',
  name: 'Shop practice',
  shortName: 'Shop prac',
  startDate: '2027-02-06',
  endDate: '2027-02-06',
  timeZone: 'America/Los_Angeles',
  programId: 'ftc',
  seasonPackId: 'demo-fictional-ftc',
  eventTier: 'standard',
  fieldSystemMode: 'allInOne',
  official: false,
  hostKind: 'groundworkInHouse',
  hostName: 'Groundwork Robotics',
  fields: [{ fieldId: '1', label: 'Field 1' }],
} as unknown as NonNullable<OpenArenaState['event']['settings']>;

function practiceState(record?: MatchRecord): OpenArenaState {
  const s = initialState();
  s.mode = { fieldMode: 'allInOne', fieldSystem: null, official: false, changedAt: null };
  s.event = { settings: SETTINGS };
  if (record) {
    s.matches = { byKey: { [record.match.matchKey]: record }, order: [record.match.matchKey], onField: { '1': record.match.matchKey } };
    s.practice = { lastNumber: record.match.number, discarded: 0 };
  }
  return s;
}

const pm2: MatchRecord = {
  match: { matchKey: 'pm2', level: 'practice', number: 2, fieldId: '1', scheduledStart: '', sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: [] }] },
  state: 'committed',
  isReplay: false,
  period: null,
  startedAt: null,
};

const value: DeskContextValue = { desk: {} as DeskInfo, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };

function render(id: string, state: OpenArenaState): string {
  const Page = PAGES.find((p) => p.id === id)!.component;
  return renderToString(
    <DeskContext.Provider value={value}>
      <Page state={state} />
    </DeskContext.Provider>,
  );
}

describe('the match key the robot page suggests', () => {
  const qm = (number: number, fieldId: string): MatchRecord => ({ ...pm2, state: 'loaded', match: { ...pm2.match, matchKey: `qm${number}`, level: 'qualification', number, fieldId } });
  const page = (records: MatchRecord[], robotKey: string | null = null, oneField = false) => {
    const s = practiceState();
    s.event = { settings: { ...SETTINGS, fields: [{ fieldId: '1', label: 'North field' }, { fieldId: '2', label: 'South field' }] } as typeof SETTINGS };
    s.matches = { byKey: Object.fromEntries(records.map((r) => [r.match.matchKey, r])), order: records.map((r) => r.match.matchKey), onField: Object.fromEntries(records.map((r) => [r.match.fieldId, r.match.matchKey])) };
    const station = { matchKey: robotKey, opModes: [], autoOpMode: null, teleopOpMode: null } as never;
    return renderToString(<BenchControls s={station} act={async () => {}} matches={fieldMatches(s)} oneField={oneField} />).replaceAll('<!-- -->', '');
  };
  const warning = 'a stop on any field stops this robot';

  it('is P1 with no match, and the match of any kind with one', () => {
    expect(page([])).toContain('value="P1"');
    expect(page([])).not.toContain('Matches on the fields');
    const one = page([qm(2, '2')], null, true);
    expect(one).toContain('value="qm2"');
    expect(one).toContain('Q2 on South field');
    expect(one).not.toContain(warning);
  });

  it('is never a guess between two fields: both are offered, and the page says what P1 does', () => {
    // The robot may be on the field that has no match yet.
    const other = page([qm(2, '2')]);
    expect(other).toContain('value="P1"');
    expect(other).toContain(warning);
    const two = page([qm(1, '1'), qm(2, '2')]);
    expect(two).toContain('value="P1"');
    expect(two).toContain('Q1 on North field');
    expect(two).toContain('Q2 on South field');
    expect(two).not.toContain('aria-checked="true"');
    expect(two).toContain(warning);
  });

  it('keeps the key the robot has when a match loads on the other field', () => {
    const two = page([qm(1, '1'), qm(2, '2')], 'qm2');
    expect(two).toContain('value="qm2"');
    expect(two).not.toContain(warning);
    // Its match left the field: the page says which key the robot still has.
    expect(page([qm(3, '2')], 'qm2', true)).toContain('The robot has match key qm2. Press New match to send qm3.');
  });
});

describe('the scheduled matches table', () => {
  it('names each field by its label, never by its id', () => {
    const s = practiceState();
    s.event = { settings: { ...SETTINGS, fields: [{ fieldId: 'field1', label: 'North field' }] } as typeof SETTINGS };
    const match: MatchRecord = { ...pm2, match: { ...pm2.match, matchKey: 'qm1', level: 'qualification', number: 1, fieldId: 'field1' }, state: 'scheduled' };
    s.matches = { byKey: { qm1: match }, order: ['qm1'], onField: {} };
    const html = render('matches', s);
    expect(html).toContain('<td>North field</td>');
    expect(html).not.toContain('<td>field1</td>');
  });
});

describe('practice matches at the desk', () => {
  it('the Matches page offers a practice match with no schedule', () => {
    const html = render('matches', practiceState());
    expect(html).toContain('Practice match');
    expect(html).toContain('Start a practice match');
    expect(html).toContain('Ctrl+Shift+P');
    expect(html).toContain('No scheduled matches yet');
    expect(html).toContain('Publish a qualification schedule, or run a practice match above.');
  });

  it('a committed practice match on the field shows its practice buttons and line', () => {
    const s = practiceState(pm2);
    s.scoring.results.pm2 = {
      matchKey: 'pm2',
      eventId: 'x',
      official: false,
      source: 'openarena',
      sides: [
        { id: 'red', teams: ['99901'], score: 45, disqualified: [], surrogates: [], rankingPoints: {}, aggregates: {} },
        { id: 'blue', teams: [], score: 30, disqualified: [], surrogates: [], rankingPoints: {}, aggregates: {} },
      ],
      result: { winner: 'red', tie: false },
      breakdown: { sides: {}, field: {} },
      committedAt: '',
    } as never;
    const html = render('matches', s);
    expect(html).toContain('Practice 2');
    for (const text of ['Run again', 'New practice match', 'Keep and clear the field', 'Discard', 'Practice. Not an official result.', 'Red 45, Blue 30. Red wins.']) expect(html).toContain(text);
    // No scheduled-match buttons and no scheduled table for a practice match.
    expect(html).not.toContain('Post to screens');
    expect(html).not.toContain('Scheduled matches');
  });

  it('a stopped practice match offers Run again, Score what was played, and Discard', () => {
    const html = render('matches', practiceState({ ...pm2, state: 'aborted', startedAt: new Date().toISOString() }));
    for (const text of ['Run again', 'Score what was played', 'Discard', 'This practice match was stopped.']) expect(html).toContain(text);
    expect(html).not.toContain('Set for replay');
  });

  it('a running practice match has Stop the match, and no Official abort', () => {
    const html = render('matches', practiceState({ ...pm2, state: 'running', startedAt: new Date().toISOString() }));
    expect(html).toContain('Stop the match');
    expect(html).not.toContain('Abort (Official)');
  });

  it('Results, Schedule, and Overview leave practice out', () => {
    const s = practiceState(pm2);
    s.scoring.results.pm2 = { matchKey: 'pm2', eventId: 'x', official: false, source: 'openarena', sides: [], breakdown: { sides: {}, field: {} }, committedAt: '' } as never;
    expect(render('results', s)).not.toContain('pm2');
    expect(render('schedule', s)).not.toContain('Published matches');
  });

  it('the dialog has one slot per station from the profile: 3 per side for FRC', () => {
    const html = renderToString(
      <PracticeDialog
        state={practiceState()}
        shape={{ sides: [{ id: 'red', label: 'Red' }, { id: 'blue', label: 'Blue' }], teamsPerSide: 3 }}
        onClose={() => {}}
      />,
    );
    expect(html).toContain('Red alliance');
    expect(html).toContain('Blue 3');
    expect(html).toContain('Pick up to 6 teams. Every slot is optional: leave one open to run without that robot.');
    expect(html).toContain('Load on the field');
  });
});

describe('after a fun match, on the Robot control page', () => {
  it('asks for each field whether its robots are away', () => {
    const s = practiceState();
    expect(renderToString(<RobotsLeft state={s} />)).toBe('');
    s.robot = { ...s.robot, left: { '1': 'Mentor match' } };
    const html = renderToString(<RobotsLeft state={s} />);
    expect(html).toContain('The robots of the mentor match may still be on Field 1. Robot control stays off until they are away.');
    expect(html).toContain('Robots are off the field');
  });
});
