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
  /** Every file read or saved so far; null when there is none. Only this store writes them, and a robot page, a Stop All's answer too, must not wait for a disk. */
  readonly #texts = new Map<string, string | null>();

  constructor(machineDir: string) {
    this.dir = join(machineDir, 'bench');
    // What a robot page shows is read now, so none waits for the disk later.
    this.hubs();
    for (const hubKey of new Set([this.selected() ?? SIMULATOR_HUB_KEY, SIMULATOR_HUB_KEY])) {
      this.results(hubKey);
      this.rules(hubKey);
    }
  }

  private text(file: string): string | null {
    const known = this.#texts.get(file);
    if (known !== undefined) return known;
    const text = existsSync(file) ? readFileSync(file, 'utf8') : null;
    this.#texts.set(file, text);
    return text;
  }

  private write(file: string, text: () => string): Promise<void> {
    return this.line.add(async () => {
      const now = text();
      await atomicWriteLater(file, now);
      this.#texts.set(file, now);
    });
  }

  private readJson<T>(file: string): T | null {
    try {
      const text = this.text(file);
      return text === null ? null : (JSON.parse(text) as T);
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
    await this.write(join(this.dir, 'hubs.json'), () => jsonText([...this.hubs().filter((h) => h.hubKey !== hub.hubKey), hub]));
  }

  selected(): string | null {
    const s = this.readJson<{ hubKey?: unknown }>(join(this.dir, 'selected.json'));
    return typeof s?.hubKey === 'string' && KEY.test(s.hubKey) ? s.hubKey : null;
  }

  select(hubKey: string | null): Promise<void> {
    return this.write(join(this.dir, 'selected.json'), () => `${JSON.stringify({ hubKey })}\n`);
  }

  results(hubKey: string): BenchResultRecord[] {
    const file = join(this.hubDir(hubKey), 'results.ndjson');
    const out: BenchResultRecord[] = [];
    for (const line of (this.text(file) ?? '').split('\n')) {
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
    const file = join(this.hubDir(hubKey), 'results.ndjson');
    const line = `${JSON.stringify(rec)}\n`;
    return this.line.add(async () => {
      const before = this.text(file);
      try {
        await appendLater(file, line);
      } catch (err) {
        // Part of it may be there.
        this.#texts.delete(file);
        throw err;
      }
      this.#texts.set(file, (before ?? '') + line);
    });
  }

  rules(hubKey: string): BenchRulesRecord | null {
    return this.readJson<BenchRulesRecord>(join(this.hubDir(hubKey), 'rules.json'));
  }

  saveRules(rec: BenchRulesRecord): Promise<void> {
    return this.write(join(this.hubDir(rec.hubKey), 'rules.json'), () => jsonText(rec));
  }

  saveRun(hubKey: string, runId: string, data: unknown): Promise<void> {
    return this.line.add(() => atomicWriteLater(join(this.hubDir(hubKey), 'runs', `${runId.replace(/[^A-Za-z0-9-]/g, '')}.json`), `${JSON.stringify(data)}\n`));
  }

  saveReport(hubKey: string, name: string, text: string): Promise<void> {
    return this.line.add(() => atomicWriteLater(join(this.hubDir(hubKey), 'reports', name.replace(/[^A-Za-z0-9._-]/g, '')), text));
  }
}
