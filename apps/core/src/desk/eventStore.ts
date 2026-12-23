/**
 * event.json and teams.json in the event folder. Writes are atomic. Settings
 * never hold a secret or a person's name.
 */

import { createHash } from 'node:crypto';
import { blankEvent, type StoredEvent, type Team } from '@openarena/domain';
import type { EventFolder } from '../folder.js';

const sorted = (teams: Team[]): Team[] => [...teams].sort((a, b) => a.number.localeCompare(b.number, 'en', { numeric: true }));
const versionOf = (teams: Team[]): string => createHash('sha256').update(JSON.stringify(teams)).digest('hex').slice(0, 16);

export class EventStore {
  #event: StoredEvent | null;
  #teams: Team[];

  constructor(private readonly folder: EventFolder) {
    const stored = folder.readJsonSafe<Partial<StoredEvent>>('event.json');
    this.#event = stored ? { ...blankEvent(), ...stored } : null;
    this.#teams = folder.readJsonSafe<Team[]>('teams.json') ?? [];
  }

  get event(): StoredEvent | null {
    return this.#event;
  }

  get teams(): Team[] {
    return this.#teams;
  }

  /** Names what the team list holds, so a save from a page with an older list can be told apart. */
  get teamsVersion(): string {
    return versionOf(this.#teams);
  }

  /** True when saving these teams would change nothing. */
  sameTeams(teams: Team[]): boolean {
    return versionOf(sorted(teams)) === this.teamsVersion;
  }

  get setupComplete(): boolean {
    return Boolean(this.#event?.wizardCompletedAt);
  }

  saveEvent(next: StoredEvent): StoredEvent {
    this.#event = next;
    this.folder.writeJson('event.json', next);
    return next;
  }

  saveTeams(teams: Team[]): Team[] {
    this.#teams = sorted(teams);
    this.folder.writeJson('teams.json', this.#teams);
    return this.#teams;
  }
}
