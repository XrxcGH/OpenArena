/**
 * The message catalog. Every line a volunteer can see comes from here: an id,
 * a plain sentence of what happened, and a plain sentence of what to do.
 * No stack traces, no bare error codes, no jargon without a fix line.
 *
 * Lanes add entries here (keep ids sorted within each group) rather than
 * writing sentences inline.
 */

export interface Message {
  id: string;
  /** What happened, in one plain sentence. */
  what: string;
  /** What to do, in one plain sentence. Empty only for pure status lines. */
  todo: string;
}

const m = (id: string, what: string, todo: string): Message => ({ id, what, todo });

export const MESSAGES = {
  // Surfaces: waiting states. A surface is never blank; it always says why.
  'surface.connecting': m('surface.connecting', 'Connecting to Fieldside.', 'This screen joins on its own. If it stays here, check that this device is on the event network.'),
  'surface.reconnecting': m('surface.reconnecting', 'Reconnecting to the desk.', 'The last picture stays up while this screen reconnects on its own.'),
  'surface.restarted': m('surface.restarted', 'This screen hit an error and restarted.', 'Nothing to do. If it keeps happening, tell the desk.'),
  'surface.noMatch': m('surface.noMatch', 'No match is loaded yet.', 'The desk loads the next match from the console.'),
  'surface.noEvent': m('surface.noEvent', 'No event is set up on this computer yet.', 'Open the setup dashboard and finish the first-run wizard.'),
  'surface.noSchedule': m('surface.noSchedule', 'No match schedule is published yet.', 'The desk publishes the schedule from Setup.'),
  'surface.noRankings': m('surface.noRankings', 'Rankings appear after the first match is committed.', ''),
  'surface.loaded': m('surface.loaded', 'Teams are setting up for this match.', 'The match starts when the field is ready.'),
  'surface.running': m('surface.running', 'Match in progress.', ''),
  'surface.scoring': m('surface.scoring', 'Scorers are entering this match.', 'Scores show when the head referee commits them.'),
  'surface.underReview': m('surface.underReview', 'The head referee is reviewing the scores.', 'Scores show when they are committed.'),
  'surface.committed': m('surface.committed', 'Final score, committed by the head referee.', ''),
  'surface.posted': m('surface.posted', 'Final score.', ''),
  'surface.aborted': m('surface.aborted', 'This match was stopped.', 'The head referee decides what happens next.'),
  'surface.replayPending': m('surface.replayPending', 'This match will be replayed.', 'Watch for the replay to load on this field.'),
  'surface.liveScore': m('surface.liveScore', 'Live score.', 'It is unofficial until the head referee commits it.'),
  'surface.clockLost': m('surface.clockLost', 'Clock lost: stop your robot.', 'Wait for the head referee before you start again.'),
  'surface.tabletClosed': m('surface.tabletClosed', 'Score entry is not open on this tablet.', 'It opens when the desk loads a match for this station.'),
  'surface.preview': m('surface.preview', 'Preview only. Nothing entered here is saved.', 'Use this page to check the layout on this tablet.'),

  // Operator UI.
  'ui.coreUnreachable': m('ui.coreUnreachable', 'Fieldside cannot reach its core right now.', 'It restarts on its own. If this stays for a minute, press Stop Fieldside and start it again.'),
  'ui.coreRestarting': m('ui.coreRestarting', 'The Fieldside core stopped and is restarting.', 'Screens keep their last picture. Nothing to do unless this repeats.'),
  'ui.coreGaveUp': m('ui.coreGaveUp', 'The Fieldside core stopped 3 times in 10 minutes, so Fieldside stopped restarting it.', 'Press Stop Fieldside, start it again, and make a diagnostics bundle if it happens again.'),

  // Boot.
  'boot.portInUse': m('boot.portInUse', 'Another program is already using this port.', 'Fieldside offers the next free port. Choose it, or close the other program.'),
  'boot.folderNotWritable': m('boot.folderNotWritable', 'Fieldside cannot write to its event folder.', 'Check that the disk is not full and that the folder is not read only.'),
  'boot.logUnreadable': m('boot.logUnreadable', 'The event log could not be read to the end.', 'Fieldside started a new log that names the old one. Nothing was rewritten.'),

  // Field system mode.
  'mode.notChosen': m('mode.notChosen', 'This event has no field system mode yet.', 'Choose linked or all-in-one in the event settings.'),
  'mode.officialLinkedOnly': m('mode.officialLinkedOnly', 'All-in-one mode is off at official events, because the official field system is the scorer there.', 'Use linked mode.'),
  'mode.matchInProgress': m('mode.matchInProgress', 'The mode cannot change while a match is loaded, running, or under review.', 'Post, abort, or unload the match first.'),
  'mode.linkedStandby': m('mode.linkedStandby', 'This event is scored by its field system.', 'Score entry is off in linked mode.'),

  // Robot control.
  'robot.unverified': m('robot.unverified', 'FTC robot control is experimental and unverified. It has not passed bench tests B0 to B16.', 'Do not rely on it to keep anyone safe. Keep a hand on Stop All and a person at each robot\'s power switch.'),
  'robot.off': m('robot.off', 'Robot control is off for this event.', 'Teams start their own robots on the timer and sounds.'),

  // Backup.
  'backup.stale': m('backup.stale', 'The last backup is more than 10 minutes old.', 'Check that the backup drive is plugged in.'),
} as const satisfies Record<string, Message>;

export type MessageId = keyof typeof MESSAGES;

export function message(id: MessageId): Message {
  return MESSAGES[id];
}

/** "what todo" as one line, for places with room for a single string. */
export function says(id: MessageId): string {
  const msg = MESSAGES[id];
  return msg.todo ? `${msg.what} ${msg.todo}` : msg.what;
}

// ---------------------------------------------------------------------------
// Badges. Shown on every operator screen; audience surfaces carry no badge.
// ---------------------------------------------------------------------------

export function modeBadge(mode: 'linked' | 'allInOne' | null, fieldSystemLabel?: string | null): string {
  if (mode === 'linked') return `Linked: ${fieldSystemLabel ?? 'the field system'} runs the field`;
  if (mode === 'allInOne') return 'All-in-one: Fieldside scores this event';
  return 'Field system mode not chosen';
}

export function robotControlBadge(setting: 'off' | 'test' | 'on'): string | null {
  if (setting === 'on') return 'Robot control on: Fieldside enables robots';
  if (setting === 'test') return 'Robot control test: adults only';
  return null;
}
