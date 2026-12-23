/** A side id as a word: red to Red. */
export const capital = (id: string): string => (id ? id[0]!.toUpperCase() + id.slice(1) : id);
