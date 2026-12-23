/**
 * The program registry. `program` on an envelope is an open string checked
 * against it, so a new program adds an entry, never a new schemaVersion.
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
}
