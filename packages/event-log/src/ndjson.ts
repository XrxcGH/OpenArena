import type { AnyEnvelope } from './envelope.js';

/** One envelope as one NDJSON line, with the trailing newline. */
export function toNdjsonLine(event: AnyEnvelope): string {
  return `${JSON.stringify(event)}\n`;
}

/** Parses NDJSON text. Blank lines are skipped; a line that is not JSON is reported by its 1-based number. */
export function parseNdjson(text: string): { events: unknown[]; badLines: number[] } {
  const events: unknown[] = [];
  const badLines: number[] = [];
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      badLines.push(index + 1);
    }
  });
  return { events, badLines };
}

/** Only events that may be served on the public feed or put in a team-facing export. */
export function publicOnly<T extends { visibility: string }>(events: readonly T[]): T[] {
  return events.filter((event) => event.visibility === 'public');
}
