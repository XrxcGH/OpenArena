import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalize, parseNdjson, type AnyEnvelope } from '@openarena/event-log';
import { startCore } from '../src/core.js';
import { streamFileName } from '../src/log.js';
import { replay } from '../src/state/reduce.js';

const golden = new URL('../../../packages/event-log/fixtures/golden/', import.meta.url);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'openarena-snap-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** An event folder as another build left it: a golden log and a snapshot whose state that build computed its own way. */
function folderFrom(version: string | null): { stream: string; events: AnyEnvelope[]; eventKey: string; program: string } {
  const text = readFileSync(new URL('ftc-all-in-one.ndjson', golden), 'utf8');
  const events = parseNdjson(text).events as AnyEnvelope[];
  const { stream, eventKey, program } = events[0]!;
  mkdirSync(join(dir, 'data', 'logs'), { recursive: true });
  mkdirSync(join(dir, 'data', 'snapshots'), { recursive: true });
  copyFileSync(new URL('ftc-all-in-one.ndjson', golden), join(dir, 'data', 'logs', streamFileName(stream)));
  const state = replay(events);
  state.scoring.results = {};
  writeFileSync(join(dir, 'data', 'snapshots', streamFileName(stream).replace(/\.ndjson$/, '.json')), JSON.stringify({ stream, throughSeq: events.length, writtenAt: '2026-12-20T00:00:00Z', ...(version ? { version } : {}), state }));
  return { stream, events, eventKey: eventKey!, program };
}

const start = (f: { eventKey: string; program: string }) =>
  startCore({ dataDir: join(dir, 'data'), settingsDir: join(dir, 'machine'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: f.eventKey, program: f.program, version: '0.1.0-beta.6', lan: false });

describe('snapshots from another build', () => {
  it.each([['beta 5, with no version', null], ['another version', '0.1.0-beta.5']])('replays the log instead of a snapshot from %s', async (_name, version) => {
    const f = folderFrom(version);
    const core = await start(f);
    expect(core.log.stream).toBe(f.stream);
    expect(canonicalize(core.state().scoring.results)).toBe(canonicalize(replay(f.events).scoring.results));
    expect(Object.keys(core.state().scoring.results).length).toBeGreaterThan(0);
    await core.close();
  });

  it('still starts from its own snapshot', async () => {
    const f = folderFrom('0.1.0-beta.6');
    const core = await start(f);
    expect(core.state().scoring.results).toEqual({});
    await core.close();
  });
});
