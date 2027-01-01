import { afterEach, describe, expect, it, vi } from 'vitest';
import demo from '@openarena/schemas/data/packs/demo-fictional-ftc.json';
import { CuePlayer, endedFrom, matchCues } from '../shared/cues.js';
import { matchLength } from '../shared/match-clock.js';

type Pack = Parameters<CuePlayer['passed']>[0];
const pack = demo as unknown as Pack;

/** A player that records tones instead of making sound. */
class Recorder extends CuePlayer {
  played: string[] = [];
  override tone(kind: 'start' | 'end' | 'abort' | 'cue'): void {
    this.played.push(kind);
  }
}

describe('the end-of-match cue', () => {
  it('plays when the match moves from running to scoring between two frames', () => {
    const end = matchLength(pack);
    const last = { key: 'qm1', sec: end - 0.2, state: 'running' };
    const from = endedFrom(last, 'qm1', 'scoring');
    expect(from).toBe(end - 0.2);
    const p = new Recorder();
    p.passed(pack, from, end);
    expect(p.played).toContain('end');
  });

  it('plays nothing for an abort, another match, or a last frame 2 s or more before the end', () => {
    const end = matchLength(pack);
    expect(endedFrom({ key: 'qm1', sec: end - 0.2, state: 'running' }, 'qm1', 'aborted')).toBeNull();
    expect(endedFrom({ key: 'qm1', sec: end - 0.2, state: 'running' }, 'qm2', 'scoring')).toBeNull();
    expect(endedFrom({ key: 'qm1', sec: null, state: 'loaded' }, 'qm1', 'scoring')).toBeNull();
    const p = new Recorder();
    p.passed(pack, endedFrom({ key: 'qm1', sec: end - 5, state: 'running' }, 'qm1', 'scoring'), end);
    expect(p.played).toEqual([]);
  });

  it('never plays the end twice when a running frame already reached the end', () => {
    const end = matchLength(pack);
    const p = new Recorder();
    p.passed(pack, end - 0.1, end + 0.1);
    p.passed(pack, endedFrom({ key: 'qm1', sec: end + 0.1, state: 'running' }, 'qm1', 'scoring'), end);
    expect(p.played.filter((k) => k === 'end')).toHaveLength(1);
  });
});

/** A browser's AudioContext: blocked until a tap unless `allowed`. */
class FakeAudio {
  static made: FakeAudio[] = [];
  static allowed = false;
  static tapped = false;
  state: string;
  currentTime = 0;
  destination = {};
  beeps = 0;
  onstatechange: (() => void) | null = null;
  constructor() {
    this.state = FakeAudio.allowed || FakeAudio.tapped ? 'running' : 'suspended';
    FakeAudio.made.push(this);
  }
  async resume() {
    if (!FakeAudio.allowed && !FakeAudio.tapped) return new Promise<void>(() => undefined);
    this.state = 'running';
  }
  async close() {
    this.state = 'closed';
  }
  createOscillator() {
    this.beeps += 1;
    return { type: '', frequency: {}, connect: (x: unknown) => x, start: () => undefined, stop: () => undefined };
  }
  createGain() {
    return { gain: { setValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined }, connect: (x: unknown) => x };
  }
}

describe('sound across a reload', () => {
  const store = () => {
    const kept = new Map<string, string>();
    return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  };
  const load = (saved: ReturnType<typeof store>) => {
    FakeAudio.tapped = false;
    vi.stubGlobal('AudioContext', FakeAudio);
    return new CuePlayer(saved);
  };
  const tap = async (p: CuePlayer, on = true) => {
    FakeAudio.tapped = true;
    await (on ? p.turnOn() : p.turnOff());
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    FakeAudio.made = [];
    FakeAudio.allowed = false;
  });

  it('is off until someone turns it on, and a device nobody asked stays off', () => {
    const p = load(store());
    expect(p.state).toBe('off');
    expect(FakeAudio.made).toHaveLength(0);
  });

  it('remembers on: after a reload it is blocked until one tap, never quietly off', async () => {
    const saved = store();
    await tap(load(saved));
    const p = load(saved);
    expect(p.state).toBe('blocked');
    await tap(p);
    expect(p.state).toBe('on');
  });

  it('comes back on its own where the browser allows it', async () => {
    const saved = store();
    await tap(load(saved));
    FakeAudio.allowed = true;
    expect(load(saved).state).toBe('on');
  });

  it('remembers off too', async () => {
    const saved = store();
    const p = load(saved);
    await tap(p);
    await tap(p, false);
    expect(p.state).toBe('off');
    expect(load(saved).state).toBe('off');
  });

  it('plays nothing while blocked, so a tap never lets out a burst of old cues', async () => {
    const saved = store();
    await tap(load(saved));
    const p = load(saved);
    const audio = FakeAudio.made.at(-1)!;
    p.tone('start');
    p.tone('end');
    expect(audio.beeps).toBe(0);
    await tap(p);
    // The tap plays the two short beeps that say sound works.
    expect(audio.beeps).toBe(2);
  });

  it('works with storage off, for this page only', async () => {
    const broken = { getItem: () => { throw new Error('off'); }, setItem: () => { throw new Error('off'); } };
    const p = load(broken);
    await tap(p);
    expect(p.state).toBe('on');
  });
});

/** What a screen plays for these frames, each as [state, seconds since the start, link lost]. */
function heard(...frames: Array<[string, number | null, boolean?]>): string[] {
  const p = new Recorder();
  let last = { key: '', sec: null as number | null, state: '' };
  for (const [state, elapsed, lost] of frames) last = matchCues(p, pack, last, { key: 'qm1', state, elapsed, lost: lost === true });
  return p.played;
}

describe('a match ended early', () => {
  const end = matchLength(pack);
  it('plays the end tone once, with a minute left', () => {
    expect(heard(['running', end - 60.2], ['scoring', end - 60], ['scoring', end - 59.7])).toEqual(['end']);
  });
  it('leaves the normal end at one end tone', () => {
    expect(heard(['running', end - 0.2], ['scoring', end + 0.1], ['scoring', end + 0.4])).toEqual(['end']);
    expect(heard(['running', end - 0.1], ['running', end + 0.1], ['scoring', end + 0.3])).toEqual(['end']);
  });
  it('stays silent on a page that loads after the end, and on one that stood still past it', () => {
    expect(heard(['scoring', end - 60], ['scoring', end - 59])).toEqual([]);
    expect(heard(['running', end - 60], ['scoring', end + 30])).toEqual([]);
  });
});

describe('a screen that lost its link', () => {
  const end = matchLength(pack);
  it('plays no cue of the match it still shows as running (L1)', () => {
    const at = (pack as unknown as { periods: Array<{ durationSec: number }> }).periods[0]!.durationSec;
    const frames = (lost: boolean) => heard(['running', at - 0.2], ['running', at + 0.1, lost], ['running', end - 0.2, lost], ['running', end + 0.1, lost]);
    expect(frames(false).length).toBeGreaterThan(0);
    expect(frames(true)).toEqual([]);
  });
});
