import { describe, expect, it } from 'vitest';
import demo from '@openarena/schemas/data/packs/demo-fictional-ftc.json';
import { CuePlayer, endedFrom } from '../shared/cues.js';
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
