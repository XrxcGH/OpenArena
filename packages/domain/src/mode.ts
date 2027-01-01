import type { FieldMode } from '@openarena/event-log';
import type { EventSettings } from './event.js';
import { isInProgress } from './match.js';
import { says } from './messages.js';
import type { OpenArenaState } from './state.js';

export const MODE_CHOICES: Array<{ mode: FieldMode; answer: string }> = [
  { mode: 'linked', answer: 'Yes: it scores the matches. This beta cannot read it yet.' },
  { mode: 'allInOne', answer: 'No: OpenArena runs and scores the matches.' },
];

/** The match that blocks a mode switch, if any: loaded, running, in scoring or review, or committed and not posted. */
export function matchBlockingModeSwitch(state: OpenArenaState): string | null {
  for (const key of state.matches.order) {
    const r = state.matches.byKey[key];
    if (r && isInProgress(r.state)) return key;
  }
  for (const [key, r] of Object.entries(state.matches.byKey)) if (isInProgress(r.state)) return key;
  return null;
}

/** Why a mode switch is refused, or null when it may go ahead. */
export function modeSwitchRefusal(state: OpenArenaState, event: Pick<EventSettings, 'official' | 'fieldSystemMode'>, target: FieldMode, fieldSystem: string | null, reason: string): string | null {
  if (target === 'allInOne' && event.official) return says('mode.officialLinkedOnly');
  if (event.fieldSystemMode === target) return `This event is already in ${target === 'linked' ? 'linked' : 'all-in-one'} mode.`;
  const blocking = matchBlockingModeSwitch(state);
  if (blocking) return `The mode cannot change while match ${blocking} is loaded, running, or under review. Post, abort, or unload it first.`;
  if (target === 'linked' && state.robot.setting.value !== 'off') return 'Robot control is on, and linked mode never drives a robot. Turn it off on the Robot page first.';
  if (target === 'linked' && !fieldSystem) return 'Choose which field system runs the matches.';
  if (reason.trim().length < 4) return 'Type a reason for the switch. It goes in the audit log.';
  if (reason.length > 200) return 'Keep the reason to 200 characters.';
  return null;
}

/** What a switch changes, for the confirmation screen. */
export function modeSwitchEffects(target: FieldMode, fieldSystemLabel: string | null): string[] {
  if (target === 'allInOne') {
    return [
      'OpenArena becomes the scorer of record. Results commit on the head referee panel.',
      'Field adapters for match state, scores, schedule, rankings, and alliances are turned off.',
      'Results already read from the field system stay, each still marked with its source.',
      `Operator screens show "All-in-one: OpenArena scores this event".`,
    ];
  }
  const name = fieldSystemLabel ?? 'the field system';
  return [
    `${name} becomes the scorer of record. OpenArena never changes it.`,
    says('mode.noAdapter'),
    'Scorer tablets and the head referee panel stop taking scores.',
    'Entries not yet committed move to the held list, marked "Not committed: the event switched to linked mode", and never show on screens.',
    'Committed results stay in the log unchanged.',
    `Operator screens show "Linked: ${name} runs the field".`,
  ];
}
