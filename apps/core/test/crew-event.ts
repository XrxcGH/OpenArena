/** One event with a referee crew on a real core, one device for each tablet. For crew.test.ts and crew-faults.test.ts. */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect } from 'vitest';
import WebSocket from 'ws';
import { initialState } from '@openarena/domain';
import { startCore, type RunningCore } from '../src/core.js';
import { replay, stateDigestInput } from '../src/state/reduce.js';
import { Device } from './device.js';

export const CODE = 'gw-admin-71x';
export const PIN = '64813';
export const NAME = 'Fixture Person';

/** The folder of the test file that runs. */
export let root: string;
export function useRoot(): void {
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'openarena-crew-'));
  });
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });
}

export type Answer = { status: number; body: any };
export const ok = (r: Answer) => {
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
export const no = (r: Answer, code: string) => {
  expect(r.body, JSON.stringify(r.body)).toMatchObject({ ok: false, code });
  return r.body;
};

let ids = 0;
export const id = (kind: string) => `${kind}-fixture${(ids += 1)}`;

/** One event with its devices. `skip` moves the clock on, so nobody waits for a lost tablet. */
export class Event {
  core!: RunningCore;
  skew = 0;
  /** A clock that nobody sets. Absent: it goes with `skew`, so that skips time. */
  steady?: () => number;
  readonly devices = new Map<string, Device>();
  constructor(readonly name: string) {}

  async open(program: 'frc' | 'ftc', eventKey: string): Promise<void> {
    this.core = await startCore(
      { dataDir: join(root, this.name, 'data'), settingsDir: join(root, this.name, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey, program, version: 'test' },
      { loopbackIsDesk: false, now: () => new Date(Date.now() + this.skew), ...(this.steady ? { steady: this.steady } : {}) },
    );
  }

  /** The device with this name. It keeps its cookies over a restart. */
  on(name: string): Device {
    const d = this.devices.get(name) ?? new Device(() => `http://127.0.0.1:${this.core.port}`);
    this.devices.set(name, d);
    return d;
  }

  async signIn(name: string, role: string): Promise<Device> {
    ok(await this.on(name).post('/api/session/sign-in', { role, code: CODE }));
    return this.on(name);
  }

  async setUp(program: 'frc' | 'ftc', seasonPackId: string, teams: number, matchesPerTeam: number, fields = 1): Promise<void> {
    await this.open(program, 'crew-shop');
    const admin = this.on('admin');
    ok(await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE }));
    const settings = {
      eventKey: 'crew-shop', name: 'Crew shop', shortName: 'Crew', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: program, seasonPackId, eventTier: 'standard',
      fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: Array.from({ length: fields }, (_, i) => ({ fieldId: String(i + 1), label: `Field ${i + 1}` })),
    };
    ok(await admin.post('/api/event/settings', { settings }));
    ok(await admin.post('/api/wizard/finish'));
    ok(await admin.post('/api/teams/import', { csv: ['number,displayName', ...Array.from({ length: teams }, (_, i) => `${(program === 'frc' ? 25501 : 99901) + i},Fixture Team ${i + 1}`)].join('\n') }));
    const gen = ok(await admin.post('/api/schedule/generate', { matchesPerTeam, minGapMatches: 0, seed: 'fixture', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 500 }));
    ok(await admin.post('/api/schedule/publish', { draftId: gen.result.draftId, acceptFailedChecks: true }));
    await this.signIn('desk', 'desk');
  }

  async crew(change: (setup: any) => void = () => undefined, names?: Record<string, string>): Promise<any> {
    const { starting } = ok(await this.on('admin').get('/api/crew'));
    change(starting);
    return ok(await this.on('admin').post('/api/crew/setup', { setup: starting, ...(names ? { names } : {}) }));
  }

  /** Joins with a new link. Gives the code of the link. */
  async join(seatId: string): Promise<string> {
    const { path } = ok(await this.on('admin').post('/api/crew/link', { seatId }));
    const token = path.split('#join=')[1];
    expect(ok(await this.on(seatId).post('/api/crew/join', { token })).seatId).toBe(seatId);
    return token;
  }

  get state() {
    return this.core.state();
  }
  types(after = 0): string[] {
    return this.core.log.events.filter((e) => e.seq > after && !['score.realtime', 'desk.backup.written'].includes(e.type)).map((e) => e.type);
  }
  sides(matchKey: string): { red: string[]; blue: string[] } {
    const [red, blue] = this.state.matches.byKey[matchKey]!.match.sides;
    return { red: red!.teams, blue: blue!.teams };
  }
  startedAt(matchKey: string) {
    return this.state.matches.byKey[matchKey]!.startedAt;
  }
  /** Who stands at a place now. */
  at(placeId: string): string {
    return this.state.crew!.placed['1']![placeId]!;
  }

  /** Every tablet says that it is here. */
  async here(except: string[] = []): Promise<void> {
    const crew = this.state.crew!.setup!.fields[0]!;
    for (const r of crew.referees) if (!except.includes(r.refereeId)) ok(await this.on(r.refereeId).get('/api/referee/context'));
    for (const s of crew.scorers) if (!except.includes(s.stationId)) ok(await this.on(s.stationId).post('/api/score/presence', { stationId: s.stationId }));
    if (this.devices.has('head')) ok(await this.on('head').get('/api/review'));
  }
  async run(matchKey: string): Promise<void> {
    ok(await this.on('desk').post('/api/match/load', { matchKey }));
    await this.here();
    ok(await this.on('desk').post('/api/match/start', { matchKey }));
  }
  async end(matchKey: string): Promise<void> {
    ok(await this.on('desk').post('/api/match/end', { matchKey }));
    this.skew += 4000;
  }
  async score(who: string, matchKey: string, stationId: string, values: Record<string, unknown> = {}, final = true): Promise<Answer> {
    ids += 1;
    return this.on(who).post('/api/score/entry', { matchKey, stationId, device: `tablet-${who}`, seq: ids, values, final });
  }
  async scorers(matchKey: string, red: Record<string, unknown> = {}, blue: Record<string, unknown> = {}): Promise<void> {
    ok(await this.score('redScorer', matchKey, 'redScorer', red));
    ok(await this.score('blueScorer', matchKey, 'blueScorer', blue));
  }
  foul(who: string, matchKey: string, side: 'red' | 'blue', kind: 'minor' | 'major', team: string | null = null, rule: string | null = null, foulId = id('f'), startedAt = this.startedAt(matchKey)): Promise<Answer> {
    return this.on(who).post('/api/foul/add', { foulId, matchKey, startedAt, side, kind, team, rule, matchClock: 36 });
  }
  vote(who: string, matchKey: string, vote: string, more: object = {}): Promise<Answer> {
    return this.on(who).post('/api/referee/vote', { matchKey, startedAt: this.startedAt(matchKey), vote, ...more });
  }
  /** Each referee sends the climb boxes, then a thumb up. */
  async thumbs(matchKey: string, except: string[] = []): Promise<void> {
    const crew = this.state.crew!.setup!.fields[0]!;
    for (const p of crew.places) {
      const who = this.state.crew!.matches[matchKey]!.places[p.placeId]!;
      if (except.includes(who)) continue;
      if (p.boxes.length > 0) ok(await this.score(who, matchKey, p.placeId));
      const { fouls } = ok(await this.on(who).get('/api/referee/context'));
      ok(await this.vote(who, matchKey, 'ready', { calls: fouls.filter((f: any) => !f.removed).length }));
    }
  }
  async review(who = 'head', matchKey?: string): Promise<any> {
    return ok(await this.on(who).get(`/api/review${matchKey ? `?match=${matchKey}` : ''}`)).crew;
  }
  /** The tablets the desk is told have no link. */
  async noLink(matchKey: string): Promise<string[]> {
    return ok(await this.on('desk').get(`/api/match/console?match=${matchKey}`)).stations.filter((s: any) => !s.here).map((s: any) => s.stationId);
  }
  async console(matchKey: string): Promise<any> {
    return ok(await this.on('desk').get(`/api/match/console?match=${matchKey}`)).crew;
  }
  async submit(matchKey: string): Promise<string> {
    const { fingerprint } = (await this.review()).submit;
    ok(await this.on('head').post('/api/review/submit', { matchKey, fingerprint, allSeen: true }));
    return fingerprint;
  }
  async post(matchKey: string, more: object = {}): Promise<any> {
    const fingerprint = (await this.console(matchKey)).submit.fingerprint ?? (await this.review('desk', matchKey)).submit.fingerprint;
    if ((await this.console(matchKey)).announce.needed) ok(await this.on('desk').post('/api/review/announced', { matchKey, fingerprint }));
    return ok(await this.on('desk').post('/api/review/post', { matchKey, fingerprint, ...more }));
  }
  /** What anybody without a sign-in can read. */
  async public(): Promise<{ state: any; text: string }> {
    const r = await new Device(() => `http://127.0.0.1:${this.core.port}`).get('/api/public-state');
    return { state: r.body, text: r.text };
  }
  /** All that a program without a sign-in can read of the event: the public state, the events after it, the same on a live link, and the state on this computer. */
  async openTexts(): Promise<string[]> {
    const viewer = new Device(() => `http://127.0.0.1:${this.core.port}`);
    const state = await viewer.get('/api/public-state');
    const live = await new Promise<string>((done, fail) => {
      const ws = new WebSocket(`ws://127.0.0.1:${this.core.port}/ws?surface=display`);
      let text = '';
      ws.on('error', fail);
      ws.on('open', () => ws.send(JSON.stringify({ t: 'resume', stream: state.body.meta.stream, afterSeq: 0 })));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        if (m.t !== 'events') return;
        text += String(raw);
        if (m.more) return;
        ws.terminate();
        done(text);
      });
    });
    return [state.text, JSON.stringify(await this.feed()), live, (await viewer.get('/api/state')).text];
  }
  /** Every event a screen gets. */
  async feed(): Promise<any[]> {
    const viewer = new Device(() => `http://127.0.0.1:${this.core.port}`);
    const { stream } = (await viewer.get('/api/public-state')).body.meta;
    return ok(await viewer.get(`/api/feed?stream=${encodeURIComponent(stream)}&afterSeq=0`)).events;
  }
  /** The log alone gives this state again. */
  sound(): void {
    expect(stateDigestInput(replay([...this.core.log.previous, ...this.core.log.events, ...this.core.log.waiting], initialState()))).toBe(stateDigestInput(this.state));
  }
}
