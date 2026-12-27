/**
 * What the core answers when it refuses a crew action: the code a page may
 * read, the HTTP status, and the exact words a person sees. {name} is filled
 * in by crewRefusal. The checks in crew.ts bring their own words, with
 * `badInput` as the code.
 */

const no = (status: number, says: string) => ({ status, says });

export const CREW_REFUSALS = {
  badInput: no(422, '{problem}'),
  noCrew: no(409, 'No crew is set up for this event. An admin sets it up on the Crew page.'),
  crewChanged: no(409, 'Another desk changed the crew meanwhile. Look at it, then make your change again.'),
  notHead: no(403, 'Only the head referee can do this. Type the head referee PIN on this device first.'),
  headElsewhere: no(403, 'Another device is the head referee now. Type the head referee PIN here to take over.'),
  headAtDesk: no(403, 'The review moved to the desk. Tell the desk what this tablet still has.'),
  takeOver: no(409, 'The head referee is on another device now. Take over here?'),
  pinNotSet: no(409, 'No head referee PIN is set. An admin sets it on the Crew page.'),
  pinNeeded: no(403, 'The head referee types their PIN for this.'),
  pinWrong: no(403, 'That is not the head referee PIN. Check it and try again.'),
  linkBad: no(403, 'This code no longer works. Ask the desk for a new one.'),
  seatTaken: no(409, 'Another tablet is already {seat}. The desk can free it on the Crew page.'),
  noPlace: no(403, 'This tablet has no place on the crew now. Ask the head referee.'),

  matchOpen: no(409, '{match} is still open on this field. The crew and the places change only between matches.'),

  foulsClosed: no(409, '{match} is {state}, so no fouls can be added.'),
  earlierRun: no(409, 'This call is from an earlier run of {match}, so it does not count.'),
  otherPlace: no(403, 'Another place made this foul. The head referee can change it.'),
  foulUnknown: no(404, 'That foul is not in this match.'),
  foulMoved: no(409, 'This foul changed since this screen showed it. Look at it again.'),
  countOnly: no(409, 'This event only counts fouls. Team and rule are not saved.'),
  fullDetails: no(409, 'This event saves each foul, not a count.'),

  sideLimit: no(422, '{side} already has {count} robots with this. Clear one first.'),

  matchRuns: no(409, '{match} is not over yet.'),
  callsOnTheWay: no(409, 'Some of your calls are not here yet. Wait until they are sent, then press READY again.'),
  withTheDesk: no(409, '{match} is already with the desk. Tell the head referee.'),
  tooSoonWithout: no(409, '{place} still has {seconds} seconds to answer.'),
  nobodyThere: no(422, 'Nobody stands at {place} in this match.'),

  cardUnknown: no(404, 'That card is not there.'),
  cardMoved: no(409, 'This card changed since this screen showed it. Look at it again.'),
  cardClosed: no(409, '{match} is {state}, so a card can no longer be given here.'),
  cardReason: no(422, 'Say why the card is taken back (3 to 200 characters).'),
  notBothRed: no(409, 'Only one alliance has a red card.'),

  notReady: no(409, '{match} cannot go to the desk yet.'),
  changed: no(409, 'Something changed since this screen showed it. Look at it again.'),
  notSubmitted: no(409, 'Waiting for the head referee to send {match}.'),
  announceFirst: no(409, 'Read the card aloud first, then press CARD ANNOUNCED.'),
  noCard: no(409, 'There is no card to read aloud.'),
  sendBackReason: no(422, 'Say why: wrong card, wrong score, or other in your own words.'),
  posted: no(409, '{match} is posted. It changes only through a correction.'),
  oldWay: no(409, 'The head referee sends the score to the desk, and the desk posts it.'),
  noMark: no(409, 'The head referee did not disqualify team {team}.'),

  replayCause: no(422, 'Say why it is played again: arena fault, not safe, or other in your own words.'),
  replayCards: no(409, 'Say for each card if the fault caused it.'),
} as const;

export type CrewRefusalCode = keyof typeof CREW_REFUSALS;

/** One refusal with its words filled in. */
export function crewRefusal(code: CrewRefusalCode, fill: Record<string, string | number> = {}): { status: number; code: CrewRefusalCode; says: string } {
  const { status, says } = CREW_REFUSALS[code];
  return { status, code, says: says.replace(/\{(\w+)\}/g, (whole, name: string) => (name in fill ? String(fill[name]) : whole)) };
}
