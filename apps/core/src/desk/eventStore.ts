/**
 * event.json and teams.json in the event folder. Writes are atomic. Settings
 * never hold a secret or a person's name.
 */

import { blankEvent, type StoredEvent, type Team } from '@fieldside/domain';
import type { EventFolder } from '../folder.js';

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

  get setupComplete(): boolean {
    return Boolean(this.#event?.wizardCompletedAt);
  }

  saveEvent(next: StoredEvent): StoredEvent {
    this.#event = next;
    this.folder.writeJson('event.json', next);
    return next;
  }

  saveTeams(teams: Team[]): Team[] {
    this.#teams = [...teams].sort((a, b) => a.number.localeCompare(b.number, 'en', { numeric: true }));
    this.folder.writeJson('teams.json', this.#teams);
    return this.#teams;
  }
}
