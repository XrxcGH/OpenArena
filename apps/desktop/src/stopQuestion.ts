/** The question before OpenArena stops. No Electron imports, so it is tested without a window. */

const andList = (names: readonly string[]): string => (names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')}, and ${names.at(-1)}`);

/** `running`: the names of the matches that run. `loses`: a Stop All, match end, or banner change is on no disk yet. `update`: the version that installs after the stop. */
export function stopQuestion(running: readonly string[], loses: boolean, restoring = false, update: string | null = null): { message: string; detail: string } {
  if (restoring) return { message: 'Stop OpenArena?', detail: 'OpenArena is restoring an event from a backup. It stops when the restore is done, never in the middle. Leave the drive with the backup plugged in.' };
  const one = running.length === 1;
  return {
    message: running.length === 0 ? 'Stop OpenArena?' : `${andList(running)} ${one ? 'is' : 'are'} running. Stop OpenArena?`,
    detail: [
      ...(running.length === 0
        ? []
        : one
          ? ['Stopping OpenArena does not stop the match. Its clock goes on, and it still shows as running if OpenArena starts again before it ends. To stop it, choose Keep running and stop the match first.']
          : ['Stopping OpenArena does not stop the matches. Their clocks go on, and they still show as running if OpenArena starts again before they end. To stop them, choose Keep running and stop the matches first.']),
      'Screens and tablets lose their connection until OpenArena starts again.',
      loses
        ? 'The last Stop All, match end, or emergency banner change is not saved. If OpenArena stops now, a match that stopped or ended shows as running again and the banner change is lost. Free disk space or check the drive first.'
        : 'The event log is kept.',
      ...(update ? [`OpenArena then updates to ${update} and opens again by itself, in about a minute. Leave the computer on.`] : []),
    ].join(' '),
  };
}