/**
 * Demo mode: a fictional FTC scrimmage for training and for trying OpenArena
 * end to end. It sets the event up through the same API the operator UI and
 * the tablets use (codes, event, teams, schedule), then plays the first few
 * matches the way a crew would: the desk loads and starts each match, the
 * scorer tablets enter, the head referee commits, and the desk posts.
 *
 * Everything here is fictional: the season pack is the fictional demo game,
 * the team numbers come from the program's fixture range, and the team names
 * are "Demo Team 1" and so on. Demo mode runs in its own folder and never
 * touches a real event or this computer's real codes.
 */

import { randomBytes } from 'node:crypto';
import { randomBreakdown, scoreBreakdown, type EventSettings, type ScheduledMatch } from '@openarena/domain';
import type { RunningCore } from './core.js';

export const DEMO_PACK_ID = 'demo-fictional-ftc';
export const DEMO_EVENT_KEY = 'demo-scrimmage';

export interface DemoCodes {
  admin: string;
  desk: string;
  official: string;
  scorer: string;
}

export interface DemoOptions {
  /** Codes to set. Absent: fresh random codes, printed for the person running the demo. */
  codes?: DemoCodes;
  teamCount?: number;
  matchesPerTeam?: number;
  /** Matches to play and post before handing over, so rankings and displays have something to show. */
  playMatches?: number;
  /** First match start, ISO 8601 with offset. Absent: the next whole hour. */
  startAt?: string;
  timeZone?: string;
  /** Seed for the schedule and the demo scores. */
  seed?: string;
}

export interface DemoSetup {
  codes: DemoCodes;
  eventKey: string;
  teams: string[];
  matchKeys: string[];
  played: string[];
}

/** A small HTTP client with its own sign-in, one per demo device. */
class DemoDevice {
  private cookie = '';
  constructor(private readonly base: string) {}
  async post(path: string, body: unknown = {}): Promise<{ status: number; body: Record<string, unknown> }> {
    const res = await fetch(`${this.base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(this.cookie ? { cookie: this.cookie } : {}) },
      body: JSON.stringify(body),
    });
    const set = res.headers.getSetCookie().map((c) => c.split(';')[0]!).filter((c) => !c.endsWith('='));
    if (set.length > 0) this.cookie = set.join('; ');
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }
  async must(path: string, body: unknown = {}): Promise<Record<string, unknown>> {
    const r = await this.post(path, body);
    if (r.status !== 200) throw new Error(`Demo setup stopped at ${path}: ${String(r.body.says ?? r.status)}`);
    return r.body;
  }
}

/** Three short words and two digits, easy to type on a tablet. */
function demoCode(): string {
  const words = ['amber', 'birch', 'cedar', 'delta', 'ember', 'fjord', 'grove', 'harbor', 'indigo', 'juniper', 'kestrel', 'lumen', 'maple', 'nimbus', 'orbit', 'pebble'];
  const b = randomBytes(5);
  return `${words[b[0]! % 16]}-${words[b[1]! % 16]}-${words[b[2]! % 16]}-${(b[3]! % 90) + 10}`;
}

export function randomDemoCodes(): DemoCodes {
  return { admin: demoCode(), desk: demoCode(), official: demoCode(), scorer: demoCode() };
}

/** A seeded number source for the demo scores (mulberry32). */
function seeded(seed: string): () => number {
  let a = 0;
  for (const ch of seed) a = (Math.imul(a, 31) + ch.charCodeAt(0)) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function nextHour(now: Date, timeZone: string): { date: string; startAt: string } {
  const start = new Date(now.getTime());
  start.setMinutes(0, 0, 0);
  start.setHours(start.getHours() + 1);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(start)
      .map((p) => [p.type, p.value]),
  );
  const local = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  const offsetMin = Math.round((local - start.getTime()) / 60_000);
  const sign = offsetMin < 0 ? '-' : '+';
  const abs = Math.abs(offsetMin);
  const offset = `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return { date, startAt: `${date}T${parts.hour}:${parts.minute}:00.000${offset}` };
}

/** What the first-run wizard would save for the demo scrimmage. */
export function demoEventSettings(date: string, timeZone: string): EventSettings {
  return {
    eventKey: DEMO_EVENT_KEY,
    name: 'Demo scrimmage (fictional)',
    shortName: 'Demo scrim',
    startDate: date,
    endDate: date,
    timeZone,
    programId: 'ftc',
    seasonPackId: DEMO_PACK_ID,
    eventTier: 'standard',
    fieldSystemMode: 'allInOne',
    official: false,
    hostKind: 'groundworkInHouse',
    hostName: 'Groundwork Robotics',
    fields: [{ fieldId: '1', label: 'Field 1' }],
  } as EventSettings;
}

/**
 * Sets up the demo scrimmage on a freshly started core with no codes and no
 * event, then plays the first matches. Refuses a core that already has an event.
 */
export async function runDemo(core: RunningCore, options: DemoOptions = {}): Promise<DemoSetup> {
  if (core.state().event.settings) throw new Error('Demo mode needs an empty event folder. This one already has an event.');
  if (core.engine.eventKey() !== DEMO_EVENT_KEY) throw new Error(`Start the core with the event key "${DEMO_EVENT_KEY}" for demo mode.`);
  const base = `http://127.0.0.1:${core.port}`;
  const codes = options.codes ?? randomDemoCodes();
  const timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
  const when = nextHour(new Date(), timeZone);
  const startAt = options.startAt ?? when.startAt;
  const date = startAt.slice(0, 10);
  const seed = options.seed ?? 'demo';

  // Codes: the admin code through the wizard, then the crew codes with the admin code typed again.
  const admin = new DemoDevice(base);
  await admin.must('/api/wizard/admin-code', { code: codes.admin, confirm: codes.admin });
  for (const role of ['desk', 'official', 'scorer'] as const) await admin.must('/api/codes/set', { role, code: codes[role], confirm: codes[role], adminCode: codes.admin });

  // The event, then the teams, then the schedule.
  await admin.must('/api/event/settings', { settings: demoEventSettings(date, timeZone) });
  await admin.must('/api/wizard/finish');
  // Fictional team numbers from the program's fixture range, never real teams.
  const profile = core.engine.profile();
  if (!profile) throw new Error('The demo program has no profile installed.');
  const first = profile.fixtureTeamRange.min;
  const teamCount = options.teamCount ?? 12;
  const teams = Array.from({ length: teamCount }, (_, i) => String(first + i + 1));
  const csv = ['number,displayName', ...teams.map((t, i) => `${t},Demo Team ${i + 1}`)].join('\n');
  await admin.must('/api/teams/import', { csv });
  const gen = await admin.must('/api/schedule/generate', { matchesPerTeam: options.matchesPerTeam ?? 4, minGapMatches: 1, seed, startAt, iterations: 20_000 });
  const draftId = (gen.result as { draftId: string }).draftId;
  await admin.must('/api/schedule/publish', { draftId, acceptFailedChecks: true });

  // The crew: the desk, the head referee, and one tablet per scorer station.
  const desk = new DemoDevice(base);
  await desk.must('/api/session/sign-in', { role: 'desk', code: codes.desk });
  const ref = new DemoDevice(base);
  await ref.must('/api/session/sign-in', { role: 'official', code: codes.official });
  const stations = core.engine.stations();
  const tablets = new Map<string, DemoDevice>();
  for (const st of stations) {
    const t = new DemoDevice(base);
    await t.must('/api/session/sign-in', { role: 'scorer', code: codes.scorer });
    tablets.set(st.stationId, t);
  }

  const pack = core.engine.pack();
  if (!pack) throw new Error(`The demo season pack "${DEMO_PACK_ID}" is not installed.`);
  const random = seeded(seed);
  const matchKeys = [...core.state().matches.order];
  const played: string[] = [];
  const playCount = Math.min(options.playMatches ?? 3, matchKeys.length);
  for (const matchKey of matchKeys.slice(0, playCount)) {
    const match: ScheduledMatch = core.state().matches.byKey[matchKey]!.match;
    await desk.must('/api/match/load', { matchKey });
    for (const [stationId, t] of tablets) await t.must('/api/score/presence', { stationId });
    await desk.must('/api/match/start', { matchKey });
    // A demo match ends at once rather than running its full length; the live matches after this run on the timer.
    await desk.must('/api/match/end', { matchKey });
    const score = scoreBreakdown(pack, match.sides, randomBreakdown(pack, match.sides, random));
    // Each tablet numbers its own entries; one entry per match here.
    const seq = played.length + 1;
    for (const st of stations) {
      const entry = score.entries.find((e) => e.side === st.side);
      const flat = ((entry?.pack as { flat?: Record<string, unknown> } | undefined)?.flat ?? {}) as Record<string, unknown>;
      const values = st.fields.length === 0 ? flat : Object.fromEntries(Object.entries(flat).filter(([path]) => st.fields.includes(path.split('.').pop()!)));
      await tablets.get(st.stationId)!.must('/api/score/entry', { matchKey, stationId: st.stationId, device: `demo-tablet-${st.stationId}`, seq, values, final: true });
    }
    await ref.must('/api/review/commit', { matchKey });
    await desk.must('/api/match/post', { matchKey });
    played.push(matchKey);
  }
  // The demo crew's tablets leave, so the first real tablet takes its station at once.
  for (const st of stations) await desk.must('/api/score/release', { stationId: st.stationId });

  return { codes, eventKey: DEMO_EVENT_KEY, teams, matchKeys, played };
}
