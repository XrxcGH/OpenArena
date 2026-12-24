/**
 * Bench records, kept per computer and per hub in the machine settings
 * folder (outside every event folder), so they survive an event switch:
 *
 *   bench/hubs.json                     saved hubs
 *   bench/selected.json                 the hub under test
 *   bench/<hubKey>/results.ndjson       results, append only
 *   bench/<hubKey>/rules.json           the last bench rules confirmation
 *   bench/<hubKey>/runs/<runId>.json    one run: OpenArena's numbers and its sends
 *   bench/<hubKey>/reports/             a copy of every report downloaded
 *
 * Never a hub password: OpenArena never reads one.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SIMULATOR_HUB_KEY, type BenchHub, type BenchResultRecord } from '@openarena/domain';
import { Line, appendLater, atomicWriteLater, jsonText } from '../folder.js';

export interface BenchRulesRecord {
  hubKey: string;
  at: string;
  items: string[];
  byRole: string;
}

/** A hub key from its serial: 'hub-' and a lower case slug for a file name. */
export function hubKeyFor(serial: string): string {
  const slug = serial
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `hub-${slug || 'unnamed'}`;
}

const KEY = /^(hub-[a-z0-9-]{1,40}|simulator)$/;

export class BenchStore {
  readonly dir: string;
  /** The saves, one after another. Each promise below is kept once the file is on the disk. */
  readonly line = new Line();

  constructor(machineDir: string) {
    this.dir = join(machineDir, 'bench');
  }

  private readJson<T>(file: string): T | null {
    if (!existsSync(file)) return null;
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as T;
    } catch {
      return null;
    }
  }

  private hubDir(hubKey: string): string {
    if (!KEY.test(hubKey)) throw new Error('Not a hub key.');
    return join(this.dir, hubKey);
  }

  hubs(): BenchHub[] {
    const list = this.readJson<BenchHub[]>(join(this.dir, 'hubs.json'));
    return Array.isArray(list) ? list.filter((h) => h && typeof h.hubKey === 'string' && KEY.test(h.hubKey)) : [];
  }

  hub(hubKey: string): BenchHub | null {
    return this.hubs().find((h) => h.hubKey === hubKey) ?? null;
  }

  async saveHub(hub: BenchHub): Promise<void> {
    if (hub.hubKey === SIMULATOR_HUB_KEY) return;
    await this.line.add(() => atomicWriteLater(join(this.dir, 'hubs.json'), jsonText([...this.hubs().filter((h) => h.hubKey !== hub.hubKey), hub])));
  }

  selected(): string | null {
    const s = this.readJson<{ hubKey?: unknown }>(join(this.dir, 'selected.json'));
    return typeof s?.hubKey === 'string' && KEY.test(s.hubKey) ? s.hubKey : null;
  }

  select(hubKey: string | null): Promise<void> {
    return this.line.add(() => atomicWriteLater(join(this.dir, 'selected.json'), `${JSON.stringify({ hubKey })}\n`));
  }

  results(hubKey: string): BenchResultRecord[] {
    const file = join(this.hubDir(hubKey), 'results.ndjson');
    if (!existsSync(file)) return [];
    const out: BenchResultRecord[] = [];
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as BenchResultRecord;
        if (r && typeof r.test === 'string') out.push({ ...r, variant: r.variant ?? '' });
      } catch {
        // A torn last line from a crash is skipped.
      }
    }
    return out;
  }

  appendResult(hubKey: string, rec: BenchResultRecord): Promise<void> {
    return this.line.add(() => appendLater(join(this.hubDir(hubKey), 'results.ndjson'), `${JSON.stringify(rec)}\n`));
  }

  rules(hubKey: string): BenchRulesRecord | null {
    return this.readJson<BenchRulesRecord>(join(this.hubDir(hubKey), 'rules.json'));
  }

  saveRules(rec: BenchRulesRecord): Promise<void> {
    return this.line.add(() => atomicWriteLater(join(this.hubDir(rec.hubKey), 'rules.json'), jsonText(rec)));
  }

  saveRun(hubKey: string, runId: string, data: unknown): Promise<void> {
    return this.line.add(() => atomicWriteLater(join(this.hubDir(hubKey), 'runs', `${runId.replace(/[^A-Za-z0-9-]/g, '')}.json`), `${JSON.stringify(data)}\n`));
  }

  saveReport(hubKey: string, name: string, text: string): Promise<void> {
    return this.line.add(() => atomicWriteLater(join(this.hubDir(hubKey), 'reports', name.replace(/[^A-Za-z0-9._-]/g, '')), text));
  }
}
