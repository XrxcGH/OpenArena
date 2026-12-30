/**
 * What the event's program offers, read from the catalog fields the core adds
 * to GET /api/desk (apps/core/src/desk/catalog.ts: programs[].robotControl and
 * packs[].rankedBy). No program-id comparisons: every difference is data.
 *
 * desk.programs is an array, so the event's program is found by id. A missing
 * robotControl field (an older core) means offered, so FTC is unchanged. A list
 * that holds programs but not the event's program means not offered.
 */

import type { DeskInfo, OpenArenaState, PackChoice, ProgramChoice } from '@openarena/domain';

export interface NotOfferedText {
  title: string;
  body: string[];
}

/** The catalog's ProgramChoiceOut, as the UI reads it. The field is absent from an older core. */
type ProgramChoiceOut = ProgramChoice & { robotControl?: { offered: boolean; notOffered: NotOfferedText | null } };
/** The catalog's PackChoiceOut, as the UI reads it. */
type PackChoiceOut = PackChoice & { rankedBy?: 'rankingPoints' | 'scoreOrder' };

type DeskPart = Pick<DeskInfo, 'event' | 'programs'>;

/** For a program with no not-offered text of its own (table play, fictional). */
export const ROBOT_NOT_OFFERED_FALLBACK: NotOfferedText = {
  title: 'Robot control is not offered for this program',
  body: ['Teams start and stop their own robots on the timer and the sounds.'],
};

/** The event bar's stop slot when robot control is not offered: the same press, the honest label. */
export const STOP_MATCH_LABEL = 'Stop match';
export const STOP_MATCH_SAYS = 'Stops the match clock and plays the stop sound. It does not stop robots: drive teams disable their own robots at their Driver Stations.';
export const STOP_MATCH_DONE = 'The match clock is stopped. Drive teams disable their own robots at their Driver Stations.';

/** How many matches run now: the stop press ends them all. */
export const runningMatches = (state: Pick<OpenArenaState, 'matches'>): number => Object.values(state.matches.byKey).filter((r) => r.state === 'running').length;

/** The words of that slot for `running` matches. Null: nobody knows how many, and it reads as for one. */
export function stopMatchWords(running: number | null): { label: string; says: string; done: string } {
  if (running === null || running < 2) return { label: STOP_MATCH_LABEL, says: STOP_MATCH_SAYS, done: STOP_MATCH_DONE };
  return {
    label: `Stop ${running} matches`,
    says: `Stops the clocks of all ${running} running matches and plays the stop sound. It does not stop robots: drive teams disable their own robots at their Driver Stations.`,
    done: `The clocks of ${running} matches are stopped. Drive teams disable their own robots at their Driver Stations.`,
  };
}

function eventProgram(desk: DeskPart): ProgramChoiceOut | null | undefined {
  const programId = desk.event?.programId;
  if (!programId) return null;
  return (desk.programs as ProgramChoiceOut[]).find((p) => p.programId === programId);
}

/** True when the event's program offers robot control, or when there is no event yet. */
export function robotControlOffered(desk: DeskPart): boolean {
  const program = eventProgram(desk);
  if (program === null) return true;
  // An empty list is an older or stubbed core: it says nothing, so FTC stays as it was.
  if (program === undefined) return (desk.programs ?? []).length === 0;
  if (!program.robotControl) return true;
  return program.robotControl.offered;
}

/**
 * Robot pages, the badge and the Settings cards show when the program offers
 * robot control, and also whenever a robot setting is not off, so the controls
 * for a live link are never hidden.
 */
export function robotUiShown(desk: DeskPart, state: Pick<OpenArenaState, 'robot'> | null | undefined): boolean {
  if (robotControlOffered(desk)) return true;
  return (state?.robot.setting?.value ?? 'off') !== 'off';
}

/** The program's own not-offered text, or the generic line. */
export function robotNotOffered(desk: DeskPart): NotOfferedText {
  const text = eventProgram(desk)?.robotControl?.notOffered;
  if (text && text.title && text.body.length > 0) return text;
  return ROBOT_NOT_OFFERED_FALLBACK;
}

/** True when the event's pack has no ranking points, so teams list in plain score order. */
export function rankedByScoreOrder(desk: Pick<DeskInfo, 'event' | 'packs'>): boolean {
  const packId = desk.event?.seasonPackId;
  if (!packId) return false;
  return (desk.packs as PackChoiceOut[]).find((p) => p.packId === packId)?.rankedBy === 'scoreOrder';
}

export const SCORE_ORDER_NOTE = 'Plain score order: this season pack has no ranking points, so teams are listed by average alliance score, not by official ranking rules.';
