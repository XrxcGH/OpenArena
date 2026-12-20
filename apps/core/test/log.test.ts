import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { canonicalize, ProgramRegistry, type EnvelopeInput } from '@fieldside/event-log';
import { EventFolder } from '../src/folder.js';
import { EventLog, LogAppendError, readStreamFile, streamFileName } from '../src/log.js';
import { replay } from '../src/state/reduce.js';
import { EventBus } from '../src/bus.js';
import { LoopLagMonitor } from '../src/watchdog.js';

const dirs: string[] = [];
function folder(): EventFolder {
  const dir = mkdtempSync(join(tmpdir(), 'fieldside-log-'));
  dirs.push(dir);
  return new EventFolder(dir);
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const open = (f: EventFolder) =>
  EventLog.open({
    folder: f,
    stream: 'fieldside:demo-event',
    program: 'ftc',
    eventKey: 'demo-event',
    writerVersion: 'test',
    mode: 'demo',
    fieldMode: null,
    programs: new ProgramRegistry(['ftc']),
  });

const base = { program: 'ftc', eventKey: 'demo-event', source: 'fieldside', confidence: 'authoritative' } as const;
const scheduled = (n: number): EnvelopeInput => ({
  ...base,
  visibility: 'public',
  type: 'match.scheduled',
  data: { matchKey: `qm${n}`, level: 'qualification', number: n, fieldId: 'f1', scheduledStart: '2026-12-20T09:00:00.000-08:00', sides: [{ id: 'red', teams: ['99901', '99902'] }, { id: 'blue', teams: ['99903', '99904'] }] },
});

describe('event log', () => {
  it('writes log.opened and keeps seq gapless across restarts', () => {
    const f = folder();
    const a = open(f);
    expect(a.events[0]!.type).toBe('log.opened');
    a.append(scheduled(1));
    a.append(scheduled(2));
    a.close();
    const b = open(f);
    expect(b.stream).toBe('fieldside:demo-event');
    expect(b.events.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(b.events[3]!.type).toBe('log.opened');
    b.close();
  });

  it('refuses events outside the catalog or with a wrong fixed visibility', () => {
    const f = folder();
    const log = open(f);
    expect(() => log.append({ ...base, visibility: 'public', type: 'made.up', data: {} })).toThrow(LogAppendError);
    expect(() => log.append({ ...scheduled(1), program: 'nope' })).toThrow(LogAppendError);
    expect(log.lastSeq).toBe(1);
    log.close();
  });

  it('cuts a torn final line and resumes', () => {
    const f = folder();
    const a = open(f);
    a.append(scheduled(1));
    a.close();
    appendFileSync(a.file, '{"schemaVersion":0,"stream":"fieldside:demo-event","seq":3,');
    const b = open(f);
    expect(b.tornTailCut).toBe(true);
    expect(b.stream).toBe('fieldside:demo-event');
    expect(b.events.map((e) => e.seq)).toEqual([1, 2, 3]);
    b.close();
    expect(readStreamFile(b.file, b.stream).events).toHaveLength(3);
  });

  it('never rewrites a damaged log; it starts a new stream that names the old one', () => {
    const f = folder();
    const a = open(f);
    a.append(scheduled(1));
    a.close();
    const text = readFileSync(a.file, 'utf8').split('\n');
    text.splice(1, 0, 'not json');
    writeFileSync(a.file, text.join('\n'));
    const b = open(f);
    expect(b.stream).toBe('fieldside:demo-event:2');
    expect(b.previousStream).toBe('fieldside:demo-event');
    expect(b.previous).toHaveLength(1);
    expect(b.events[0]!.data).toMatchObject({ previousStream: 'fieldside:demo-event' });
    expect(readFileSync(a.file, 'utf8')).toBe(text.join('\n'));
    b.close();
  });

  it('names files safely on Windows', () => {
    expect(streamFileName('fieldside:demo-event')).toBe('fieldside%3Ademo-event.ndjson');
  });
});

describe('replay', () => {
  it('gives byte-identical state from the same log', () => {
    const f = folder();
    const log = open(f);
    for (let n = 1; n <= 3; n += 1) log.append(scheduled(n));
    log.append({ ...base, visibility: 'public', type: 'match.loaded', data: { matchKey: 'qm1', fieldId: 'f1', sides: [{ id: 'red', teams: ['99901', '99902'] }, { id: 'blue', teams: ['99903', '99904'] }], isReplay: false } });
    log.append({ ...base, visibility: 'public', type: 'match.started', data: { matchKey: 'qm1', fieldId: 'f1' } });
    log.append({ ...base, visibility: 'public', type: 'emergency.raised', data: { kind: 'hold', message: 'Matches are on hold.', raisedBy: 'desk' } });
    const first = canonicalize(replay(log.events));
    const second = canonicalize(replay(readStreamFile(log.file, log.stream).events));
    expect(second).toBe(first);
    const state = replay(log.events);
    expect(state.matches.byKey.qm1!.state).toBe('running');
    expect(state.matches.onField.f1).toBe('qm1');
    expect(state.alerts.emergency?.kind).toBe('hold');
    expect(state.matches.order).toEqual(['qm1', 'qm2', 'qm3']);
    log.close();
  });

  it('ignores a lifecycle event the state machine refuses', () => {
    const f = folder();
    const log = open(f);
    log.append(scheduled(1));
    log.append({ ...base, visibility: 'public', type: 'match.posted', data: { matchKey: 'qm1' } });
    expect(replay(log.events).matches.byKey.qm1!.state).toBe('scheduled');
    log.close();
  });
});

describe('bus and watchdog', () => {
  it('resumes from the ring or says why it cannot', () => {
    const bus = new EventBus(3);
    const ev = (seq: number) => ({ stream: 's', seq, visibility: 'public' }) as never;
    for (let s = 1; s <= 5; s += 1) bus.publish(ev(s));
    expect(bus.length).toBe(3);
    expect(bus.since('s', 3)).toMatchObject({ ok: true });
    expect(bus.since('s', 1)).toEqual({ ok: false, reason: 'gap' });
    expect(bus.since('other', 2)).toEqual({ ok: false, reason: 'otherStream' });
  });

  it('measures event-loop lag', () => {
    let t = 0;
    const m = new LoopLagMonitor(500, () => t);
    m.start();
    m.stop();
    t = 800;
    m.tick();
    expect(m.lagMs).toBe(300);
  });
});
