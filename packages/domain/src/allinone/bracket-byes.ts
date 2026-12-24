/**
 * Brackets for 3, 5, 6, and 7 alliances. The manuals give no bracket for them, so each is the season's next bigger
 * bracket with byes for the seeds that are not there: the best alliances wait, as standard seeding does. A bye's
 * match is not played, and its place in the lower bracket passes the other alliance on.
 */

import type { BracketMatch, PlayoffFormat, SeasonPack, SlotRef } from '@openarena/schemas';

type Slot = SlotRef | 'bye';

const NUMBER = ['', '', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'];

/** `format` for fewer alliances. */
export function bracketWithByes(format: PlayoffFormat, alliances: number): PlayoffFormat {
  const winner = new Map<string, Slot>();
  const loser = new Map<string, Slot>();
  const slot = (ref: SlotRef): Slot => {
    if ('seed' in ref) return ref.seed > alliances ? 'bye' : ref;
    if ('winnerOf' in ref) return winner.get(ref.winnerOf) ?? ref;
    return loser.get(ref.loserOf) ?? ref;
  };
  const matches: BracketMatch[] = [];
  let pause = 0;
  for (const m of format.matches) {
    const red = slot(m.red);
    const blue = slot(m.blue);
    if (red === 'bye' || blue === 'bye') {
      winner.set(m.id, red === 'bye' ? blue : red);
      loser.set(m.id, 'bye');
      // The manual's break before a match that is not played comes before the next one.
      pause = Math.max(pause, m.breakBeforeMin ?? 0);
      continue;
    }
    const breakBeforeMin = Math.max(pause, m.breakBeforeMin ?? 0);
    const label = m.label.replace(/^Match \d+/, `Match ${matches.length + 1}`);
    const { breakBeforeMin: _was, ...rest } = m;
    matches.push({ ...rest, label, red, blue, ...(breakBeforeMin > 0 ? { breakBeforeMin } : {}) });
    pause = 0;
  }
  const label = format.label.replace(/^\w+ alliances/, `${NUMBER[alliances] ?? alliances} alliances`);
  return { ...format, id: `${format.id.replace(/-\d+$/, '')}-${alliances}`, label, alliances, matches };
}

/** The pack with a bracket for every number of alliances up to its biggest one, and the manual's own counts back in use. */
export function withByes<P extends Pick<SeasonPack, 'alliances' | 'playoffFormats'>>(pack: P): P {
  const sizes = pack.playoffFormats.map((f) => f.alliances);
  const more: PlayoffFormat[] = [];
  for (let n = 3; n < Math.max(0, ...sizes); n += 1) {
    if (sizes.includes(n)) continue;
    const base = pack.playoffFormats.filter((f) => f.alliances > n && f.kind !== 'bestOf').sort((a, b) => a.alliances - b.alliances)[0];
    if (base) more.push(bracketWithByes(base, n));
  }
  const manual = pack.alliances?.manualCountsWithoutBracket;
  if (more.length === 0 && !manual) return pack;
  const { manualCountsWithoutBracket: _m, ...rules } = pack.alliances ?? ({} as NonNullable<SeasonPack['alliances']>);
  return {
    ...pack,
    playoffFormats: [...pack.playoffFormats, ...more].sort((a, b) => a.alliances - b.alliances),
    ...(pack.alliances ? { alliances: { ...rules, allianceCountByTeams: [...(manual ?? []), ...rules.allianceCountByTeams] } } : {}),
  };
}

/** The number of alliances the manual forms from this many teams, or null when it gives none. */
export function officialAllianceCount(pack: Pick<SeasonPack, 'alliances'>, teams: number): number | null {
  const rows = [...(pack.alliances?.manualCountsWithoutBracket ?? []), ...(pack.alliances?.allianceCountByTeams ?? [])];
  return rows.find(([min, max]) => teams >= min && teams <= max)?.[2] ?? null;
}
