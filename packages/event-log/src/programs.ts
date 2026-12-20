/**
 * The program registry. `program` on an envelope is an open string checked
 * against this registry, so a new program (a successor program, a fictional
 * test program) adds a registry entry, never a new schemaVersion.
 *
 * Ids are always the lowercase program profile id, never a display string.
 */

export const PROGRAM_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;

export class ProgramRegistry {
  #ids = new Set<string>();

  constructor(ids: Iterable<string> = []) {
    for (const id of ids) this.add(id);
  }

  add(id: string): void {
    if (!PROGRAM_ID_PATTERN.test(id)) {
      throw new Error(`"${id}" is not a program id. Program ids are lowercase letters, digits, and dashes.`);
    }
    this.#ids.add(id);
  }

  has(id: string): boolean {
    return this.#ids.has(id);
  }

  list(): string[] {
    return [...this.#ids].sort();
  }
}
