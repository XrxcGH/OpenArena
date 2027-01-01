/**
 * The message catalog. Every line a volunteer can see comes from here: an id,
 * a plain sentence of what happened, and a plain sentence of what to do.
 * No stack traces, no bare error codes, no jargon without a fix line.
 *
 * Lanes add entries here (keep ids sorted within each group) rather than
 * writing sentences inline.
 */

import { DEFAULT_ADMIN_CODE } from './roles.js';

export interface Message {
  id: string;
  /** What happened, in one plain sentence. */
  what: string;
  /** What to do, in one plain sentence. Empty only for pure status lines. */
  todo: string;
}

const m = (id: string, what: string, todo: string): Message => ({ id, what, todo });

/** What a second desk says where a job is done only on the OpenArena computer. */
export const MAIN_ONLY_SAYS = 'Do this on the OpenArena computer.';

export const MESSAGES = {
  // Surfaces: waiting states. A surface is never blank; it always says why.
  'surface.connecting': m('surface.connecting', 'Connecting to OpenArena.', 'This screen joins on its own. If it stays here, check that this device is on the event network.'),
  'surface.reconnecting': m('surface.reconnecting', 'Reconnecting to the desk.', 'The last picture stays up while this screen reconnects on its own.'),
  'surface.reconnectingScores': m('surface.reconnectingScores', 'Reconnecting. The scores shown may be old.', 'The last picture stays up while this screen reconnects on its own.'),
  'surface.restarted': m('surface.restarted', 'This screen hit an error and restarted.', 'Nothing to do. If it keeps happening, tell the desk.'),
  'surface.noMatch': m('surface.noMatch', 'No match is loaded yet.', 'The desk loads the next match from the console.'),
  'surface.firstMatch': m('surface.firstMatch', 'No match is loaded yet.', 'The first match starts at {time}.'),
  'surface.firstMatchLate': m('surface.firstMatchLate', 'No match is loaded yet.', 'The first match is running late.'),
  'surface.noEvent': m('surface.noEvent', 'No event is open.', 'Open an event, or set one up, in OpenArena on the event computer.'),
  'surface.noSchedule': m('surface.noSchedule', 'No match schedule is published yet.', 'The desk publishes it on the Schedule page.'),
  'surface.allPlayed': m('surface.allPlayed', 'All matches are played.', ''),
  'surface.noRankings': m('surface.noRankings', 'Rankings appear after the first match is committed.', ''),
  'surface.loaded': m('surface.loaded', 'Teams are setting up for this match.', 'The match starts when the field is ready.'),
  'surface.running': m('surface.running', 'Match in progress.', ''),
  'surface.scoring': m('surface.scoring', 'Scorers are entering this match.', 'The final score shows when the head referee commits it.'),
  'surface.underReview': m('surface.underReview', 'The head referee is reviewing the scores.', 'The final score shows when it is committed.'),
  'surface.committed': m('surface.committed', 'Final score, committed.', ''),
  'surface.committedHeld': m('surface.committedHeld', 'The score is committed.', 'The final score shows when the desk posts it.'),
  'surface.posted': m('surface.posted', 'Final score.', ''),
  'surface.aborted': m('surface.aborted', 'This match was stopped.', 'The head referee decides what happens next.'),
  'surface.replayPending': m('surface.replayPending', 'This match will be played again.', 'The earlier result does not count.'),
  'surface.liveScore': m('surface.liveScore', 'Live score.', 'It is unofficial until the head referee commits it.'),
  'surface.clockLost': m('surface.clockLost', 'Clock lost: stop your robot.', 'Wait for the head referee before you start again.'),
  'surface.linkLost': m('surface.linkLost', 'This timer lost its link to the desk.', 'The clock keeps counting, but it cannot show a stop. Follow the head referee.'),
  'surface.tabletClosed': m('surface.tabletClosed', 'Score entry is not open on this tablet.', 'It opens when the desk loads a match for this station.'),
  'surface.preview': m('surface.preview', 'Preview only. Nothing entered here is saved.', 'Use this page to check the layout on this tablet.'),
  'surface.practiceRunning': m('surface.practiceRunning', 'Practice match in progress.', 'It does not count toward rankings or results.'),
  'surface.practiceScoring': m('surface.practiceScoring', 'Scorers are entering this practice match.', 'The final score shows when the desk is done.'),
  'surface.practiceFinal': m('surface.practiceFinal', 'Practice match, final score.', 'It does not count toward rankings or results.'),
  'surface.practiceStopped': m('surface.practiceStopped', 'This practice match was stopped.', 'The desk decides what happens next.'),
  'surface.upNextEstimated': m('surface.upNextEstimated', 'Times are estimates from the pace of play.', ''),
  'surface.upNextScheduled': m('surface.upNextScheduled', 'Times are from the published schedule.', ''),

  // Alliance selection and playoffs. {name} marks a value the page fills in.
  'playoffs.alreadyIn': m('playoffs.alreadyIn', 'Team {team} is already taking part.', ''),
  'playoffs.alreadyOut': m('playoffs.alreadyOut', 'Team {team} is already marked not taking part.', ''),
  'playoffs.back': m('playoffs.back', 'Team {team} is taking part again.', ''),
  'playoffs.backupNotSeeded': m('playoffs.backupNotSeeded', 'Team {team} was not in alliance selection, so it cannot be a backup.', 'Choose another team.'),
  'playoffs.backupOut': m('playoffs.backupOut', 'Team {team} is marked not taking part in the playoffs, so it cannot be a backup.', 'Choose another team.'),
  'playoffs.backupWithdrawn': m('playoffs.backupWithdrawn', 'Team {team} is withdrawn on Schedule, so it cannot be a backup.', 'Choose another team.'),
  'playoffs.cannotReturn': m('playoffs.cannotReturn', 'Alliances have already chosen without team {team}, so it cannot come back now.', 'Undo those answers first, or restart alliance selection.'),
  'playoffs.captainChose': m('playoffs.captainChose', 'Alliance {alliance} has already chosen, so its captain stays.', 'Undo the answers back to its pick first, or restart alliance selection.'),
  'playoffs.correctionMoves': m('playoffs.correctionMoves', 'This correction changes who won {match}: {now} instead of {before}. The bracket and the matches after it follow the corrected result.', 'Confirm to apply the correction.'),
  'playoffs.correctionStarted': m('playoffs.correctionStarted', 'This correction changes who won {match}, and {later} already started because of the old result. OpenArena cannot apply it, and the committed score stays.', 'Write down the correct score, record a request for review on Results and rankings, and tell the event lead. The backup OpenArena keeps already has this commit, so restoring it does not undo it.'),
  'playoffs.correctionUnload': m('playoffs.correctionUnload', 'This correction changes who won {match}, and {later} loaded because of the old result.', 'Unload first, then correct the score again.'),
  'playoffs.extraFinal': m('playoffs.extraFinal', 'An alliance is out at its second loss, so {matches} is not needed.', 'Update the bracket to take it off the schedule.'),
  'playoffs.noNextCaptain': m('playoffs.noNextCaptain', 'No team is left to take the place of team {team} as a captain.', 'Invite another team.'),
  'playoffs.notSeeded': m('playoffs.notSeeded', 'Team {team} was not in the list when alliance selection started.', 'Restart alliance selection so it can take part.'),
  'playoffs.offSchedule': m('playoffs.offSchedule', '{match} is not needed, so it is off the schedule.', ''),
  'playoffs.offUntilDecided': m('playoffs.offUntilDecided', '{match} is off the schedule until the matches before it are decided.', ''),
  'playoffs.otherAlliances': m('playoffs.otherAlliances', 'The alliances changed in {matches}.', ''),
  'playoffs.out': m('playoffs.out', 'Team {team} is not taking part in the playoffs.', 'Its results and rank stay.'),
  'playoffs.outNote': m('playoffs.outNote', 'Mark a team that is not eligible or is leaving. Every captain below it moves up one.', 'Its results and rank stay, and it still counts toward the number of alliances.'),
  'playoffs.pickedAlready': m('playoffs.pickedAlready', 'Team {team} is already on alliance {alliance}.', 'Undo the answers back to that pick first, or restart alliance selection.'),
  'playoffs.reopenFirst': m('playoffs.reopenFirst', 'The alliances are set.', 'Reopen alliance selection first.'),
  'playoffs.shortAlliance': m('playoffs.shortAlliance', 'No team is left for alliance {alliance} to pick.', 'Finish alliance selection, and each alliance plays with the teams it has.'),
  'playoffs.updateFirst': m('playoffs.updateFirst', 'The bracket has not followed the last result yet, so {match} may have the wrong alliances.', 'Open Alliances and playoffs, press Update the bracket, then load the match.'),
  'playoffs.startsTooEarly': m('playoffs.startsTooEarly', '{match} cannot start: the matches before it are not all decided.', 'Unload it, and play those first.'),
  'playoffs.waitsForEarlier': m('playoffs.waitsForEarlier', 'The matches before {matches} are not all decided.', 'Update the bracket to take {matches} off the schedule until they are.'),
  'playoffs.withdrawn': m('playoffs.withdrawn', 'Team {team} is withdrawn on Schedule, so it is not in alliance selection.', 'If the team is here, put it back under Change the schedule on Schedule. If alliance selection has started, restart it after that.'),
  'playoffs.withdrawnList': m('playoffs.withdrawnList', 'Withdrawn on Schedule, so not in alliance selection: {teams}.', 'If a team is here, put it back under Change the schedule on Schedule. If alliance selection has started, restart it after that.'),

  // Scorer tablet and head referee panel. {name} marks a value the page fills in.
  'review.allSent': m('review.allSent', 'All {count} stations sent final.', ''),
  'review.bothSent': m('review.bothSent', 'Both stations sent final.', ''),
  'review.commitNote': m('review.commitNote', 'Commit makes this the event\'s record.', 'A change after this is a correction with a written reason.'),
  'review.commitPractice': m('review.commitPractice', 'A practice match does not count.', ''),
  'review.committed': m('review.committed', 'Committed. This result is now the event record.', 'The desk posts it to the screens.'),
  'review.committedPractice': m('review.committedPractice', 'Committed. Practice only, it does not count.', ''),
  'review.diffMany': m('review.diffMany', '{count} values differ between stations.', 'Settle each one, then commit.'),
  'review.diffOne': m('review.diffOne', 'One value differs between {stations}.', 'Settle it, then commit.'),
  'review.diffOneStations': m('review.diffOneStations', 'One value differs between stations.', 'Settle it, then commit.'),
  'review.elseAgrees': m('review.elseAgrees', 'Everything else agrees.', ''),
  'review.tapLost': m('review.tapLost', 'The last foul tap got no answer.', 'Check that the count is right, then tap again if it is not.'),
  'review.foulsAsk': m('review.foulsAsk', 'Fouls are not checked yet.', 'Check the foul counts and disqualifications, then mark them. The desk waits for this.'),
  'review.foulsDone': m('review.foulsDone', 'Fouls checked at {time}.', 'Changing a foul or a disqualification clears this.'),
  'review.lost': m('review.lost', '{station} was marked lost: {count} of its {values} not set.', 'Set them below, or score them as zero with a reason.'),
  'review.lostNamed': m('review.lostNamed', '{stations} {was} marked lost.', ''),
  'review.lostPart': m('review.lostPart', 'The part {stations} sent will stand.', ''),
  'review.noDiffs': m('review.noDiffs', 'No values differed between stations.', ''),
  'review.noShowOut': m('review.noShowOut', 'No-show: {teams}.', 'This match does not count for {them}.'),
  'review.noShowZero': m('review.noShowZero', 'No-show: {teams}.', 'Saved as disqualified: 0 points and 0 ranking points for this match.'),
  'review.oneSent': m('review.oneSent', 'The station sent final.', ''),
  'review.otherWaiting': m('review.otherWaiting', '{match} is waiting for review.', ''),
  'review.foulsOpen': m('review.foulsOpen', 'Fouls are not checked.', ''),
  'review.notEntered': m('review.notEntered', '{values} not entered.', ''),
  'review.ready': m('review.ready', 'Ready to commit.', ''),
  'review.refOver': m('review.refOver', 'Where a scorer sent another value, the score does not use it.', ''),
  'review.refValues': m('review.refValues', 'The head referee set {values}.', 'Press Drop to let the scorer\'s value count again, or zero if no scorer sent one.'),
  'review.running': m('review.running', 'The match is running. Fouls are open now.', 'The screens show each foul at once, marked Unofficial. Disqualify, other values, and the commit open when the match ends.'),
  'review.sentCount': m('review.sentCount', '{sent} of {stations} stations sent final.', '{names} {have} not sent final. The newest entry from each is in the totals.'),
  'review.settledAll': m('review.settledAll', 'All {count} differences are settled.', ''),
  'review.settledBoth': m('review.settledBoth', 'Both differences are settled.', ''),
  'review.settledOne': m('review.settledOne', 'The one difference is settled.', ''),
  'review.unfinished': m('review.unfinished', 'The commit did not finish, so no score is saved.', 'Check any disqualified team below, then commit it again.'),
  'review.unfinishedRest': m('review.unfinishedRest', 'The score is saved, but the commit did not finish.', 'Commit it again to bring the rankings or the bracket up to date.'),
  'review.untouched': m('review.untouched', 'No tablet entered these values, so they count as zero.', 'If one is wrong, set it under Set a value, or send the match back.'),
  'review.waitingFinal': m('review.waitingFinal', 'Waiting for {stations} to send final.', 'Ask the scorer to send final, or mark the station lost with a reason.'),
  'review.waitingSync': m('review.waitingSync', 'Waiting for {stations} to send final.', 'Wait for the entry to sync, or mark the station lost with a reason.'),
  'scorer.check': m('scorer.check', 'Check every value against the field.', 'Change anything that is wrong, then send final. Send final works with nothing entered: zero is an answer.'),
  'scorer.checkMissing': m('scorer.checkMissing', 'Check every value against the field.', 'Change anything that is wrong. {count} not entered: Send final lists them first.'),
  'scorer.closedStation': m('scorer.closedStation', 'Entry opens when the match starts.', 'Wrong station? Change it at the bottom of this page.'),
  'scorer.held': m('scorer.held', 'The desk refused an entry.', 'It is at the bottom of this page. Send it again or discard it.'),
  'scorer.live': m('scorer.live', 'Entry is open.', 'Every change is saved on this tablet and sent to the desk.'),
  'scorer.missingMany': m('scorer.missingMany', '{count} values are not entered.', 'They count as shown. Check them against the field, then send final.'),
  'scorer.missingOne': m('scorer.missingOne', 'One value is not entered.', 'It counts as shown. Check it against the field, then send final.'),
  'scorer.taken': m('scorer.taken', 'Another tablet already scores this station.', 'Use that tablet, or ask the desk to free this station on Matches.'),
  'scorer.closed': m('scorer.closed', 'Entry opens when the match starts.', ''),
  'scorer.review': m('scorer.review', 'The head referee is reviewing this match.', 'Entries are closed. If something is wrong, tell the head referee.'),
  'scorer.sending': m('scorer.sending', 'Sending final to the head referee.', ''),
  'scorer.sent': m('scorer.sent', 'Sent to the head referee.', 'Entry is locked while they review it. If something is wrong, tell the head referee; they can send it back.'),
  'scorer.sentAt': m('scorer.sentAt', 'Sent to the head referee at {time}.', 'Entry is locked while they review it. If something is wrong, tell the head referee; they can send it back.'),
  'scorer.sentBack': m('scorer.sentBack', 'The head referee sent this back.', 'Check every value against the field, change anything that is wrong, then send final again.'),
  'scorer.sentBackWhy': m('scorer.sentBackWhy', 'The head referee sent this back: {reason}.', 'Check every value against the field, change anything that is wrong, then send final again.'),

  // Operator UI.
  'ui.coreUnreachable': m('ui.coreUnreachable', 'OpenArena cannot reach its core right now.', 'Stop All keeps trying. The core restarts on its own. On a second computer, check its network. If this stays for a minute, stop OpenArena on its own computer and start it again.'),
  'ui.coreRestarting': m('ui.coreRestarting', 'The OpenArena core stopped and is restarting.', 'Screens keep their last picture. Nothing to do unless this repeats.'),
  'ui.coreGaveUp': m('ui.coreGaveUp', 'The OpenArena core stopped 3 times in 10 minutes, so OpenArena stopped restarting it.', 'Close OpenArena and start it again. If it happens again, send the maintainers the logs folder of this event, in Documents, OpenArena, events.'),

  // Boot.
  'boot.coreFailed': m('boot.coreFailed', 'The OpenArena core could not start.', 'Restart the computer. If it happens again, send the maintainers the logs folder of this event, in Documents, OpenArena, events.'),
  'boot.portInUse': m('boot.portInUse', 'Another program is already using this port.', 'OpenArena offers the next free port. Choose it, or close the other program.'),
  'core.restartMatch': m('core.restartMatch', 'A match is running.', 'Restart OpenArena after this match ends.'),
  'core.restartNotHere': m('core.restartNotHere', 'This run cannot restart itself.', 'Close OpenArena and start it again.'),
  'core.restarting': m('core.restarting', 'Restarting the OpenArena core.', 'This page comes back on its own.'),
  'core.restartLost': m('core.restartLost', 'The OpenArena core has not come back to this page.', 'Look at the OpenArena window on this computer. If OpenArena is not running, start it again.'),
  'core.closeStuck': m('core.closeStuck', 'OpenArena could not close this event in time, so it stopped.', 'Start OpenArena again. The event log is saved.'),
  'boot.restoreRuns': m('boot.restoreRuns', 'A restore of this event is still running, though its window is closed.', 'Wait a few minutes, then start OpenArena again. Do not turn off this computer.'),
  'boot.folderInUse': m('boot.folderInUse', 'Another OpenArena on this computer already has this event open.', 'Close the other OpenArena, then start this one again.'),
  'boot.folderNotWritable': m('boot.folderNotWritable', 'OpenArena cannot write to its event folder.', 'Check that the disk is not full and that the folder is not read only.'),
  // The event of this start did not open, so the Events home did. {event} and {folder} are filled in.
  'boot.eventNotWritable': m('boot.eventNotWritable', 'OpenArena could not open {event}, because it cannot write to its folder, {folder}.', 'Check that the disk is not full and that nothing in that folder is read only, then open the event again.'),
  'boot.eventReturns': m('boot.eventReturns', 'OpenArena could not open {event}, because it cannot write to its folder, {folder}.', 'Free disk space, and check that nothing in that folder is read only. OpenArena then opens the event by itself.'),
  'boot.eventDamaged': m('boot.eventDamaged', 'OpenArena could not open {event}. Its settings file, event.json, is damaged, and the event log has no copy of it.', 'Put a good copy of event.json in {folder}, then open the event again.'),
  'boot.eventFailed': m('boot.eventFailed', 'OpenArena could not open {event}. Its folder is {folder}.', 'Try to open it again. If that fails, send the maintainers its logs folder.'),
  'boot.logUnreadable': m('boot.logUnreadable', 'The event log could not be read to the end.', 'OpenArena started a new log that names the old one. Nothing was rewritten.'),

  // An update of OpenArena itself.
  'update.match': m('update.match', '{match} is loaded or running, so OpenArena does not update now.', 'Update after it ends and is off the field.'),
  'update.emergency': m('update.emergency', 'The emergency banner is up, so OpenArena does not update now.', 'Update after the emergency is over and the banner is cleared.'),
  'update.event': m('update.event', 'An event is in progress, so the update waits.', 'It installs by itself after the event.'),
  'update.post': m('update.post', '{match} is saved and not posted yet, so the update waits.', 'Post it first.'),
  'update.tablets': m('update.tablets', 'A tablet is connected, so the update waits.', 'Close the tablets, then close OpenArena.'),
  'update.restore': m('update.restore', 'A restore is under way, so OpenArena does not update now.', 'Restart OpenArena to finish the restore, or cancel it. Then update.'),
  'update.notSaved': m('update.notSaved', 'The last Stop All, match end, or emergency banner change is not saved yet, so OpenArena does not update now.', 'Free disk space or check the drive, then try again.'),
  'update.noBackup': m('update.noBackup', 'OpenArena could not back up this event first, so it did not update.', 'Check the backup folder on the Reports and backup page, then try again.'),

  // The event log and the disk.
  'log.writeFailed': m('log.writeFailed', 'OpenArena could not save this to the event log, so it was not recorded.', 'Free disk space or check the drive, then try again.'),
  'log.savedNotLogged': m('log.savedNotLogged', 'The change is saved, but OpenArena could not add it to the event log.', 'Free disk space or check the drive, then save it again.'),
  'log.safetyNotSaved': m('log.safetyNotSaved', 'The last Stop All, match end, or emergency banner change took effect, but it is not saved to the event log yet.', 'Free disk space or check the drive, and keep OpenArena open. It then saves this by itself.'),
  'log.restartLoses': m('log.restartLoses', 'The last Stop All, match end, or emergency banner change is not saved. If OpenArena stops or restarts now, a match that stopped or ended shows as running again and the banner change is lost.', 'Free disk space or check the drive first. OpenArena then saves it by itself.'),
  'log.restartWaits': m('log.restartWaits', 'OpenArena cannot write to the event log, so it might not start again after a restart. Stop All keeps working while it stays open.', 'Free disk space or check the drive, then restart.'),
  'log.partlySaved': m('log.partlySaved', 'OpenArena saved only part of this.', 'Free disk space or check the drive, then try again.'),
  'log.notRepaired': m('log.notRepaired', 'A write to the event log failed part way and OpenArena could not take it back out, so it records nothing more until it can.', 'Free disk space or check the drive, then try again.'),
  'log.damaged': m('log.damaged', 'The event log file {file} is damaged after entry {seq}, so anything recorded in it after that is not in the results.', 'Check the results against the paper score sheets, enter any missing match again, and keep that file.'),
  'log.missing': m('log.missing', 'The event log file {file} is damaged after entry {seq}. It had entries up to {through}, and what was in them is not in the results.', ''),
  'log.missingResults': m('log.missingResults', 'These results are missing or older: {matches}.', ''),
  'log.missingBackup': m('log.missingBackup', 'The backup in {path} still has entries up to {through}.', 'Before the next match, open Reports, check that backup, and restore it. OpenArena keeps the damaged file.'),
  'log.missingSetup': m('log.missingSetup', 'The team list or the event settings are not the same as in that backup, and the restore brings the old ones back.', 'Write down what changed, and make those changes again after the restore.'),
  'log.missingWentOn': m('log.missingWentOn', 'The event went on since, so do not restore the backup in {path}: that would take out newer entries.', 'Check the results against the paper score sheets, enter any missing match again, and keep that backup and that file.'),
  'log.missingEntered': m('log.missingEntered', 'Every match with a result in it has a result again. The event went on since, so do not restore the backup in {path}: that would take out newer entries.', 'Keep that backup and that file.'),
  'log.backupsUnread': m('log.backupsUnread', 'OpenArena could not read the backup folder, so there may be a backup that has more.', 'Connect the backup drive, then open Reports before the next match and check the backup there.'),
  'log.missingNoBackup': m('log.missingNoBackup', 'OpenArena found no backup that has them.', 'Check the results against the paper score sheets, enter any missing match again, and keep that file.'),
  'log.parted': m('log.parted', 'A backup of this event has entries that the event log lacks. The two are the same up to entry {seq}.', ''),
  'log.askMissing': m('log.askMissing', 'The event log lost results: {matches}.', ''),
  'log.askDamaged': m('log.askDamaged', 'The event log is damaged, so results may be missing.', ''),
  'log.askBackup': m('log.askBackup', 'A backup still has them. Once another match starts, a restore would take that match out again.', 'Restore the backup first, or start without the lost results and enter them again later.'),
  'log.askUnread': m('log.askUnread', 'OpenArena could not read the backup folder, so a backup may still have them.', 'Connect the backup drive and restart OpenArena first, or start without them and enter them again later.'),
  'log.askPaper': m('log.askPaper', 'OpenArena knows no backup that has them.', 'You can start now. Enter them again from the paper score sheets.'),
  'log.backupsNotCompared': m('log.backupsNotCompared', 'OpenArena could not read the backup folder when this event opened, so it does not know whether a backup has results that are missing here.', 'Connect the backup drive, then press Back up now.'),
  'log.snapshotFailed': m('log.snapshotFailed', 'OpenArena could not save the file that makes it start faster. Every score is still in the event log.', 'Free disk space or check the drive.'),

  // Field system mode.
  'mode.notChosen': m('mode.notChosen', 'This event has no field system mode yet.', 'Choose linked or all-in-one in the event settings.'),
  'mode.officialLinkedOnly': m('mode.officialLinkedOnly', 'All-in-one mode is off at official events, because the official field system is the scorer there.', 'Use linked mode.'),
  'mode.noAdapter': m('mode.noAdapter', 'This beta cannot read a field system yet, so linked screens stay on standby with no matches, schedule, or scores.', 'Show those from the field system itself.'),
  'mode.matchInProgress': m('mode.matchInProgress', 'The mode cannot change while a match is loaded, running, or under review.', 'Post, abort, or unload the match first.'),
  'mode.linkedStandby': m('mode.linkedStandby', 'This event is scored by its field system.', 'Score entry is off in linked mode.'),

  // Robot control.
  'robot.unverified': m('robot.unverified', 'FTC robot control is experimental and unverified. It has not passed bench tests B0 to B16.', 'Do not rely on it to keep anyone safe. Keep a hand on Stop All and a person at each robot\'s power switch.'),
  'robot.defaultCode': m('robot.defaultCode', `Robot control cannot be turned on while the admin code is the default, ${DEFAULT_ADMIN_CODE}.`, 'Change the admin code on the Roles and access page first.'),
  'robot.noDefaultCode': m('robot.noDefaultCode', `The admin code cannot be ${DEFAULT_ADMIN_CODE} while robot control is on.`, 'Choose another code, or turn robot control off on the Settings page first.'),
  'robot.easyCode': m('robot.easyCode', 'Robot control needs an admin code that is hard to guess.', 'Use at least 8 characters, and more than a common word with numbers. Change it on the Roles and access page first.'),
  'robot.noEasyCode': m('robot.noEasyCode', 'That code is too easy to guess while robot control is on.', 'Use at least 8 characters, and more than a common word with numbers, or turn robot control off on the Settings page first.'),
  'robot.off': m('robot.off', 'Robot control is off for this event.', 'Teams start their own robots on the timer and sounds.'),

  // The restart notice: what changed, and that a restart between matches puts it into effect.
  'restart.event': m('restart.event', 'Setup changed the event.', 'Restart OpenArena between matches to open its event log.'),
  'restart.eventSwitch': m('restart.eventSwitch', 'Another event was chosen on this computer.', 'Restart OpenArena to open it.'),
  'restart.network': m('restart.network', 'The networks changed on the Displays page.', 'Restart OpenArena between matches to serve them.'),
  'restart.networkBack': m('restart.networkBack', 'A network OpenArena was set to serve is back on this computer.', 'Restart OpenArena between matches to serve screens on it.'),
  'restart.port': m('restart.port', 'The port changed on the Displays page.', 'Restart OpenArena between matches to use it.'),

  // Setup and the first-run wizard.
  'setup.wizardNeeded': m('setup.wizardNeeded', 'This event is not set up yet.', 'Finish the setup steps on the desk. The other pages open after that.'),
  // The fallback restart notice, for a core that sends no restart reasons.
  'setup.restartNeeded': m('setup.restartNeeded', 'This change takes effect when OpenArena restarts.', 'Press Restart OpenArena now, between matches.'),
  'setup.eventKeyLocked': m('setup.eventKeyLocked', 'The event key cannot change after the wizard, because the event log is named for it.', 'Set up a new event folder to use a different key.'),
  'setup.modeUseSwitch': m('setup.modeUseSwitch', 'The field system mode changes only through Switch mode, with the admin code and a reason.', 'Use Switch mode on the Event page, between matches.'),
  'setup.fileBehind': m('setup.fileBehind', 'The change is in the event log, but OpenArena could not write it to its file too.', 'Free disk space or check the drive, then save it again.'),
  'setup.notSaved': m('setup.notSaved', 'OpenArena could not save this change, so nothing changed.', 'Free disk space or check the drive, then try again.'),
  // A setup file that was damaged at start. {kept} is the name it has now.
  'setup.eventRepaired': m('setup.eventRepaired', 'The event settings file, event.json, was damaged, so OpenArena used the copy in the event log.', 'Check the Event page. The damaged file is kept in the event folder as {kept}.'),
  'setup.teamsRepaired': m('setup.teamsRepaired', 'The team list file, teams.json, was damaged, so OpenArena used the copy in the event log, which has no team notes.', 'Check the Teams page and type the notes again. The damaged file is kept in the event folder as {kept}.'),
  'setup.teamsLost': m('setup.teamsLost', 'The team list file, teams.json, was damaged, and the event log has no copy of it.', 'Enter the team list again on the Teams page. The damaged file is kept in the event folder as {kept}.'),
  'teams.changed': m('teams.changed', 'Someone else changed the team list while you were editing it, so your changes are not saved yet.', 'Add their changes to your list, check it, then press Save teams.'),
  'setup.settingsLost': m('setup.settingsLost', 'The settings file of this computer, settings.json, was damaged, so OpenArena started with the settings of a new computer.', 'On the Displays page, pick the networks and the port again, and turn the second desk on if you use it. The damaged file is kept in the machine folder, beside the events folder, as {kept}.'),
  'setup.libraryLost': m('setup.libraryLost', 'The file that says which event is open, library.json, was damaged.', 'Check that the right event is open. If it is not, open it on the Events page. Your events are still there. The damaged file is kept in the machine folder, beside the events folder, as {kept}.'),
  'setup.levelBack': m('setup.levelBack', 'The event settings file had the event level {was}, but every saved result is counted by {now}. The event log has probably lost the entry that changed it, so OpenArena uses {now} again.', 'If {was} is right, open Results and rankings and count the ranking again.'),
  'setup.eventMissing': m('setup.eventMissing', 'The event settings file, event.json, was missing or empty, so OpenArena used the copy in the event log.', 'Check the Event page.'),
'setup.teamsMissing': m('setup.teamsMissing', 'The team list file, teams.json, was missing or empty, so OpenArena used the copy in the event log, which has no team notes.', 'Check the Teams page and type the notes again.'),
'setup.saved': m('setup.saved', 'Saved.', ''),

  // Access: roles, the admin code, and sessions.
  'access.adminCodeFirst': m('access.adminCodeFirst', 'Set the admin code first.', 'The admin code is step 1 of the first-run wizard.'),
  'access.adminCodeExists': m('access.adminCodeExists', 'The admin code is already set.', 'Change it on the Roles and access page, with the current admin code.'),
  'access.signInNeeded': m('access.signInNeeded', 'This needs a signed-in role.', 'Sign in as that role with the admin code.'),
  'access.wrongCode': m('access.wrongCode', 'That code is not right.', 'Check the code and try again.'),
  'access.defaultCode': m('access.defaultCode', `Still the default, ${DEFAULT_ADMIN_CODE}. That is fine while only this computer is used.`, 'To change it, open Roles and access.'),
  'access.defaultCodeHere': m('access.defaultCodeHere', `The admin code is still the default, ${DEFAULT_ADMIN_CODE}.`, 'Change it here if you want one that only your crew knows.'),
  'access.defaultCodeServed': m('access.defaultCodeServed', `The admin code is still ${DEFAULT_ADMIN_CODE}, which is public, so anyone on this network can sign in and change scores.`, 'To change it, press Change code on the Roles and access page.'),
  'access.adminCodeNeeded': m('access.adminCodeNeeded', 'This change needs the admin code.', 'Type the admin code and try again.'),
  'access.signInToGoOn': m('access.signInToGoOn', 'Type the admin code to go on.', 'What you typed is still here.'),
  'access.signInEnded': m('access.signInEnded', 'Your admin sign-in ended.', 'Type the admin code to go on. What you typed is still here.'),
  'access.wrongOrigin': m('access.wrongOrigin', 'This request came from another site, so OpenArena refused it.', 'Use OpenArena\'s own pages.'),
  'access.codeInUrl': m('access.codeInUrl', 'Codes are never accepted in an address or a header.', 'Sign in on the sign-in page.'),
  'access.noQrForRole': m('access.noQrForRole', 'QR sign-in is never offered for Admin or Field lead.', 'Type the admin code on the device.'),

  // The desk on a second computer.
  'second.defaultCode': m('second.defaultCode', `The second desk cannot be turned on while the admin code is the default, ${DEFAULT_ADMIN_CODE}.`, 'Change the admin code on the Roles and access page first.'),
  'second.easyCode': m('second.easyCode', 'The second desk needs an admin code that is hard to guess.', 'Use at least 8 characters, and more than a common word with numbers. Change it on the Roles and access page first.'),
  'second.noDefaultCode': m('second.noDefaultCode', `The admin code cannot be ${DEFAULT_ADMIN_CODE} while the second desk is on.`, 'Choose another code, or turn the second desk off on the Displays page first.'),
  'second.noEasyCode': m('second.noEasyCode', 'That code is too easy to guess while the second desk is on.', 'Use at least 8 characters, and more than a common word with numbers, or turn the second desk off on the Displays page first.'),
  'second.off': m('second.off', 'The second desk is turned off.', 'To turn it on, open the Displays page on the OpenArena computer.'),
  'second.ended': m('second.ended', 'The sign-in of this second desk ended, so nothing was changed.', 'Sign in again.'),
  'second.signIn': m('second.signIn', 'This second desk is not signed in.', 'Type the admin code to go on.'),
  'second.offNotSaved': m('second.offNotSaved', 'The second desk is off now, but OpenArena could not save that, so it would be on again after a restart.', 'Free disk space or check the drive. OpenArena then saves it by itself.'),
  'second.endNotSaved': m('second.endNotSaved', 'That second desk is signed out now, but OpenArena could not save that, so it would be signed in again after a restart.', 'Free disk space or check the drive. OpenArena then saves it by itself.'),

  // Network and TLS.
  'net.loopbackOnly': m('net.loopbackOnly', 'OpenArena serves only this computer until a network is picked.', 'Pick the event network on the Displays page.'),
  'net.fieldNetwork': m('net.fieldNetwork', 'This looks like a field or robot network.', 'Serve on it only with the field technical advisor\'s OK, and never scan it.'),
  'net.teamFacingLater': m('net.teamFacingLater', 'Team connections come in a later beta, so OpenArena does not serve on a team-facing network yet.', 'Pick a production or venue network.'),
  'net.addressGone': m('net.addressGone', 'The network OpenArena was set to serve on is not on this computer now.', 'Plug the network back in, or pick another one. OpenArena serves this computer only until then.'),
  'net.portReserved': m('net.portReserved', 'That port belongs to a system OpenArena meets at events.', 'Pick another port, such as 8720.'),
  'net.teamToolRunning': m('net.teamToolRunning', 'A team tool is running on this computer, so OpenArena does not serve the network.', 'Close the Driver Station or Kinetic Dashboard. The OpenArena computer runs no team tools.'),
  'net.busy': m('net.busy', 'OpenArena is answering too many requests right now.', 'Wait a few seconds and try again.'),
  'net.certNew': m('net.certNew', 'OpenArena made a new security certificate for this computer.', 'Set it up again on each tablet and screen: open the address and follow the certificate steps.'),
  'net.certRenewsSoon': m('net.certRenewsSoon', 'The first time OpenArena starts after {date}, it makes a new security certificate.', 'Plan time then to set up each tablet and screen again.'),
  'net.certHeld': m('net.certHeld', 'OpenArena keeps its security certificate for this event. It stops working on {date}.', 'After the event, start OpenArena again and set up each tablet and screen with the new certificate.'),
  'net.certUpgraded': m('net.certUpgraded', 'OpenArena now uses a safer security certificate. Tablets and screens set up before refuse to connect.', 'Before your event, set up each one again on the Displays page, and remove its old certificate.'),
  'net.certLost': m('net.certLost', 'The security certificate files were missing or damaged, so OpenArena made a new certificate.', 'Set up each tablet and screen again on the Displays page.'),
  'net.certOldUntil': m('net.certOldUntil', 'Your tablets keep working with the old security certificate until {date}. A new or changed network address ends it sooner.', 'Keep this computer on the same network. After the event, start OpenArena again, set up each tablet and screen again, and remove its old certificate.'),
  'net.certOldKeyLeft': m('net.certOldKeyLeft', 'OpenArena could not remove an old certificate key from this computer.', 'Close other programs that may use it, such as a backup, then start OpenArena again.'),
  'net.certUnreadable': m('net.certUnreadable', 'OpenArena could not read or save its security certificate, so it does not serve the network.', 'Check that the disk is not full, then start OpenArena again.'),
  'net.certRefused': m('net.certRefused', 'These devices do not trust the certificate yet: {devices}.', 'Set up each one with the steps here.'),

  // Emergency banner and status cards.
  'emergency.confirmRaise': m('emergency.confirmRaise', 'The banner shows on the audience displays, field timers, pit displays, and tablets until it is cleared. The front page and the test card do not show it.', 'Press Raise banner to confirm.'),
  'emergency.confirmShelter': m('emergency.confirmShelter', 'The banner shows on the audience displays, field timers, pit displays, and tablets until it is cleared. The front page and the test card do not show it.', 'Press Storm or Other to raise it.'),
  'emergency.confirmClear': m('emergency.confirmClear', 'Clearing takes the banner off every screen.', 'Every screen then shows its own page again.'),
  'emergency.raisedNotSaved': m('emergency.raisedNotSaved', 'The banner is up on the connected screens, but it is not saved to the event log yet.', 'Free disk space or check the drive. OpenArena then saves it by itself.'),
  'emergency.clearedNotSaved': m('emergency.clearedNotSaved', 'The banner is off every screen, but that is not saved to the event log yet.', 'Free disk space or check the drive. OpenArena then saves it by itself.'),
  'emergency.blocksStart': m('emergency.blocksStart', 'The emergency banner is up, so no match can start.', 'Clear the banner when it is safe, then start the match.'),
  'emergency.blocksRobot': m('emergency.blocksRobot', 'The emergency banner is up, so no robot can start.', 'Clear the banner when it is safe, then try again.'),
  'late.stopAll': m('late.stopAll', 'Stop All was pressed after this start.', 'Start again if the field is clear.'),
  'late.emergency': m('late.emergency', 'The emergency banner went up after this start.', 'Start again if the field is clear.'),
  'late.match': m('late.match', 'A match was stopped after this start.', 'Start again if the field is clear.'),
  'late.hold': m('late.hold', 'The event was held after this start.', 'Start again if the field is clear.'),
  'late.robot': m('late.robot', 'A robot was stopped after this was pressed.', 'Press it again if the field is clear.'),
  'late.restarted': m('late.restarted', 'OpenArena restarted after this start.', 'Start again if the field is clear.'),
  'late.old': m('late.old', 'This press reached OpenArena too late, so it did nothing.', 'Look at the robot and the field, then press again.'),
  'late.noValue': m('late.noValue', 'Stop All or an emergency came after this match was loaded.', 'If the field is clear, unload the match, load it again, and start it.'),
  'match.neverStarted': m('match.neverStarted', 'This match was stopped before it started, so there is nothing to score.', 'Set it for a replay, or unload it to put it back in the schedule.'),
  'match.neverStartedPractice': m('match.neverStartedPractice', 'This practice match was stopped before it started, so there is nothing to score.', 'Run it again, or discard it.'),
  'emergency.otherUp': m('emergency.otherUp', 'Another emergency banner is up now, so nothing was cleared.', 'Read the banner, then clear it if it is safe.'),
  'emergency.noneUp': m('emergency.noneUp', 'No emergency banner is up.', ''),

  // Status cards on the desk.
  'card.cleared': m('card.cleared', 'The status card is cleared.', ''),
  'card.returnPassed': m('card.returnPassed', 'That return time has passed.', 'Pick a time later than now, or leave it empty.'),
  'card.up': m('card.up', 'The status card is up on the screens.', ''),

  // Not built yet in this beta.
  'beta.notBuilt': m('beta.notBuilt', 'This part of OpenArena is not built yet in this beta.', 'Use the paper fallback for now and tell the maintainers what you needed.'),

  // Backup.
  'backup.failed': m('backup.failed', 'The last backup could not be written.', 'Check that the backup drive is plugged in and not full, then press Back up now.'),
  'backup.noLocation': m('backup.noLocation', 'No backup location is set, so this event has no second copy.', 'An admin sets a backup folder, such as a USB drive, on the Reports and backup page.'),
  'backup.keptOther': m('backup.keptOther', 'The folder {kept} already holds a different or longer event log with this event key. OpenArena left it alone and backs up to {used}.', 'If this computer replaces the one that wrote it, restore from that folder on the Reports and backup page.'),
  'backup.restoredConfirm': m('backup.restoredConfirm', 'This event was rebuilt from a backup.', 'The head referee confirms the next match before anything starts.'),
  'backup.stale': m('backup.stale', 'The last backup is more than 10 minutes old.', 'Check that the backup drive is plugged in.'),

  // All-in-one scoring.
  'aio.commitUnfinished': m('aio.commitUnfinished', 'OpenArena could not finish saving this score.', 'Check that the disk is not full, then commit the match again on the head referee panel.'),
  'aio.correctionUnfinished': m('aio.correctionUnfinished', 'The score is corrected, but OpenArena could not update the rankings.', 'Check that the disk is not full, then commit the match again on the head referee panel.'),
  'aio.dropChanged': m('aio.dropChanged', 'The value for {what} changed after this screen showed it.', 'Check it, then press Drop again.'),
  'aio.eventNotSetUp': m('aio.eventNotSetUp', 'This event is not set up yet.', 'An admin saves the event settings on the Event page first.'),
  'aio.dqChanged': m('aio.dqChanged', 'The disqualified teams changed since this screen showed them.', 'Check them, then commit again.'),
  'aio.scoreChanged': m('aio.scoreChanged', 'The score changed since this screen showed it.', 'Check it, then commit again.'),
  'aio.foulsNotChecked': m('aio.foulsNotChecked', 'The fouls for this match are not marked as checked.', 'Ask the head referee to mark them, or commit anyway.'),
  'aio.matchNotFound': m('aio.matchNotFound', 'There is no match with that key in the schedule.', 'Check the match number, or publish a schedule first.'),
  'aio.newerValue': m('aio.newerValue', 'There is a newer value for {what}.', 'Check it, then set the value again.'),
  'aio.noSchedule': m('aio.noSchedule', 'No schedule is published yet.', 'An admin generates a schedule, checks its quality lines, and publishes it.'),
  'aio.noTeams': m('aio.noTeams', 'No teams are in the list yet.', 'An admin imports the team list from a CSV file on the Event page.'),
  'aio.notAllInOne': m('aio.notAllInOne', 'OpenArena does not score this event, because it is not in all-in-one mode.', 'An admin sets the field system mode to all-in-one on the Event page.'),
  'aio.packMissing': m('aio.packMissing', 'The season pack for this event is not on this computer.', 'Update OpenArena to the newest version.'),
  'aio.partlySaved': m('aio.partlySaved', 'OpenArena saved only part of this.', 'Check that the disk is not full, then check the match before you try again.'),
  'aio.rankingsCaughtUp': m('aio.rankingsCaughtUp', 'The score already has these values. The rankings are up to date now.', ''),
  'aio.reviewWaiting': m('aio.reviewWaiting', 'It opens here when a match ends.', ''),
  'aio.scoreOffline': m('aio.scoreOffline', 'This tablet is offline. Entries are kept here and sent when it reconnects.', 'Keep scoring. Do not close this page.'),
  'aio.scoreSaved': m('aio.scoreSaved', 'Entry received by the desk.', ''),
  'aio.staleEntry': m('aio.staleEntry', 'Another tablet has been the {station} since this entry was made.', 'Check the values, then tap Send again, or discard the entry.'),

  // Sign-in.
  'auth.firstRun': m('auth.firstRun', 'No admin code is set yet.', 'Set it in setup on the OpenArena computer first.'),
  'auth.needRole': m('auth.needRole', 'This needs a role this device has not signed in with.', 'Sign in as that role with the admin code.'),
  'auth.wrongCode': m('auth.wrongCode', 'That is not the admin code.', 'Check the code and try again.'),

  // Opening, closing, or making an event. {event} and {folder} are filled in.
  // A Stop All on the Events home, for the event that waits to open. {matches} and {event} are filled in.
  'events.homeStop': m('events.homeStop', 'It stops {matches} in {event} as soon as that event opens again.', ''),
  'events.homeStopNotSaved': m('events.homeStopNotSaved', 'This Stop All is not saved, so {matches} in {event} may go on when that event opens again.', 'Free disk space or check the drive, and keep OpenArena open. It then saves this by itself.'),
  'events.staysOpen': m('events.staysOpen', 'OpenArena cannot write to the log of the open event, so that event stays open and nothing changed.', 'Free disk space or check the drive, then try again.'),
  'events.cannotWrite': m('events.cannotWrite', 'OpenArena cannot write to {event}, so it was not opened. Its folder is {folder}.', 'Check that the disk is not full and that nothing in that folder is read only, then try again.'),
  'events.closingNoMatch': m('events.closingNoMatch', 'This event is closing, so no match can load or start.', 'Wait for OpenArena to restart.'),
  'events.closingNoSchedule': m('events.closingNoSchedule', 'This event is closing, so no schedule was made.', 'Open the event again, then make the schedule.'),
  'events.switchCalledOff': m('events.switchCalledOff', 'The emergency banner went up, so OpenArena did not switch events.', 'When the emergency is over, clear the banner and choose the event again. Other devices must sign in again.'),

  // Deleting an event from the Events home or the Open an event dialog. {name} marks a value the page fills in.
  'events.closedNoBackup': m('events.closedNoBackup', 'OpenArena could not write a backup as it closed this event, so the newest results have no second copy.', 'Check the backup drive, open the event again, and press Back up now on Reports.'),
  'events.deleteBackup': m('events.deleteBackup', 'The backup that holds the most of this event is from {when}, in {folder}. It is kept.', ''),
  'events.deleteNoBackup': m('events.deleteNoBackup', 'OpenArena found no backup of this event.', 'Back it up first if you may need it.'),
  'events.deleteNoBackupIn': m('events.deleteNoBackupIn', 'OpenArena found no backup of this event in {folder}.', 'Back it up first if you may need it.'),
  'events.deleteBackupUnknown': m('events.deleteBackupUnknown', 'OpenArena could not check for a backup of this event, because it cannot read its settings.', 'Look in the backup folder first if you may need one.'),
  'events.deleteBackupUnproven': m('events.deleteBackupUnproven', "OpenArena found a backup with this event's key ({when}) in {folder}, but could not check that it is this event's.", 'Look at it first if you may need it.'),
  'events.deleteCode': m('events.deleteCode', 'Type the admin code to delete it.', ''),
  'events.deleteConfirm': m('events.deleteConfirm', 'This deletes {event} from this computer: its settings, teams, schedule, scores, event log, and exports folder.', 'This cannot be undone.'),
  'events.deleteCopies': m('events.deleteCopies', '{count} copies of this event, kept when a backup was restored, are deleted too. This event has everything in them.', ''),
  'events.deleteCopy': m('events.deleteCopy', 'A copy of this event, kept when a backup was restored, is deleted too. This event has everything in it.', ''),
  'events.deleteMatch': m('events.deleteMatch', '1 match has a score.', ''),
  'events.deleteMatches': m('events.deleteMatches', '{count} matches have scores.', ''),
  'events.deleteMatchesUnknown': m('events.deleteMatchesUnknown', 'OpenArena could not read its event log, so it cannot say how many matches have scores.', ''),
  'events.deleteNoMatches': m('events.deleteNoMatches', 'No match has a score yet.', ''),
  'events.deleteLastChange': m('events.deleteLastChange', 'The last change was {when}.', ''),
  'events.deleteDetailsFailed': m('events.deleteDetailsFailed', 'OpenArena could not check what this event holds.', 'Close this and try again.'),
  'events.movedAside': m('events.movedAside', 'Kept from before the restore', ''),
  'events.copyOpen': m('events.copyOpen', 'This is the event as it was before a restore, not the event in use.', 'To go back, open the other one under File, Open event.'),
  'events.deleteAside': m('events.deleteAside', 'This folder was kept from before a restore. It can hold results that the restored event does not have.', ''),
  'events.openAside': m('events.openAside', 'The event kept from before the restore and the restored event stay apart. What you enter in one is not in the other.', ''),
  'events.deleted': m('events.deleted', '{event} is deleted.', ''),
  'events.deletedLeftover': m('events.deletedLeftover', '{event} is deleted, but some of its files are still in use and could not be removed.', 'Close any program that uses them. OpenArena removes them the next time it starts.'),
  'events.deletedNotLogged': m('events.deletedNotLogged', '{event} is deleted, but OpenArena could not add that to the event log.', 'Free disk space or check the drive.'),
} as const satisfies Record<string, Message>;

/** The status cards the desk can put up, by the names the screens show (surfaces/shared/says.js). */
export const STATUS_CARD_LABELS = {
  lunch: 'Lunch',
  break: 'Break',
  technicalDelay: 'Technical delay',
  fieldReset: 'Field reset',
  custom: 'Announcement',
} as const;

export type MessageId = keyof typeof MESSAGES;

export function message(id: MessageId): Message {
  return MESSAGES[id];
}

/** "what todo" as one line, for places with room for a single string. */
export function says(id: MessageId): string {
  const msg = MESSAGES[id];
  return msg.todo ? `${msg.what} ${msg.todo}` : msg.what;
}

/** Why an update waits for a match, by the name of that match. */
/** A saved match that was not posted holds an update that nobody asked for. */
export const updateWaitsForPost = (match: string): string => says('update.post').replace('{match}', () => match);
export const updateWaitsFor = (match: string): string => says('update.match').replace('{match}', () => match);

// ---------------------------------------------------------------------------
// Badges. Shown on every operator screen; audience surfaces carry no badge.
// ---------------------------------------------------------------------------

export function modeBadge(mode: 'linked' | 'allInOne' | null, fieldSystemLabel?: string | null): string {
  if (mode === 'linked') return `Linked: ${fieldSystemLabel ?? 'the field system'} runs the field`;
  if (mode === 'allInOne') return 'All-in-one: OpenArena scores this event';
  return 'Field system mode not chosen';
}

export function robotControlBadge(setting: 'off' | 'test' | 'on'): string | null {
  if (setting === 'on') return 'Robot control on: OpenArena enables robots';
  if (setting === 'test') return 'Robot control test: adults only';
  return null;
}
