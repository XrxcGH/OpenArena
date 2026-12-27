import type { EventSettings, HostKind } from './event.js';
import type { StoredEvent } from './desk.js';
import { says } from './messages.js';

export const WIZARD_STEPS = ['adminCode', 'host', 'program', 'event', 'network', 'teams', 'ready'] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];

export const WIZARD_STEP_LABELS: Record<WizardStep, string> = {
  adminCode: 'Admin code',
  host: 'Whose event',
  program: 'Program and mode',
  event: 'Name and dates',
  network: 'Network',
  teams: 'Teams',
  ready: 'Ready check',
};

/** A blank event for the wizard. Settings with no default stay null until a person chooses. */
export function blankEvent(): StoredEvent {
  return {
    eventKey: '',
    name: '',
    shortName: '',
    startDate: '',
    endDate: '',
    timeZone: '',
    programId: '',
    seasonPackId: '',
    eventTier: 'standard',
    fieldSystemMode: null,
    fieldSystemSource: null,
    official: false,
    hostKind: 'groundworkInHouse',
    hostName: '',
    venueName: null,
    playoffFormat: null,
    allianceCount: null,
    fields: [{ fieldId: 'field1', label: 'Field 1' }],
    tables: [],
    language: 'en',
    scorerStations: [],
    backupLocationLabel: null,
    robotControl: 'off',
    fieldLeadRefs: {},
    safetyTestRecords: [],
    groundworkCredit: true,
    wizardCompletedAt: null,
  };
}

/** What the wizard still needs, one sentence each. Empty when the event can finish setup. */
export function wizardMissing(event: Partial<StoredEvent> | null, adminCodeSet: boolean): string[] {
  const missing: string[] = [];
  if (!adminCodeSet) missing.push('Set the admin code.');
  if (!event) return [...missing, 'Choose whose event this is.', 'Choose the program and season pack.', 'Choose the field system mode.', 'Name the event.'];
  if (!event.hostKind) missing.push('Choose whose event this is.');
  if (!event.programId) missing.push('Choose the program.');
  if (!event.seasonPackId) missing.push('Choose the season pack.');
  if (!event.fieldSystemMode) missing.push('Choose the field system mode: linked or all-in-one.');
  if (event.fieldSystemMode === 'linked' && !event.fieldSystemSource) missing.push('Choose which field system runs the matches.');
  if (event.fieldSystemMode === 'allInOne' && event.official) missing.push(says('mode.officialLinkedOnly'));
  for (const p of eventSettingsProblems(event)) missing.push(p);
  return missing;
}

const EVENT_KEY = /^[a-z0-9][a-z0-9-]{1,39}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidTimeZone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Field-level problems with event settings, one sentence each. */
export function eventSettingsProblems(e: Partial<EventSettings>): string[] {
  const p: string[] = [];
  if (!e.name || e.name.trim().length === 0) p.push('Give the event a name.');
  else if (e.name.length > 80) p.push('The event name is at most 80 characters.');
  if (!e.eventKey || !EVENT_KEY.test(e.eventKey)) p.push('The event key is 2 to 40 lowercase letters, digits, or dashes, starting with a letter or digit.');
  if (!e.shortName || e.shortName.trim().length === 0) p.push('Give the event a short name for score bars.');
  else if (e.shortName.length > 12) p.push('The short name is at most 12 characters, so it fits on score bars.');
  if (!e.startDate || !DATE.test(e.startDate)) p.push('Pick the first day of the event.');
  if (!e.endDate || !DATE.test(e.endDate)) p.push('Pick the last day of the event.');
  if (e.startDate && e.endDate && DATE.test(e.startDate) && DATE.test(e.endDate) && e.endDate < e.startDate) p.push('The last day cannot be before the first day.');
  if (!e.timeZone || !isValidTimeZone(e.timeZone)) p.push('Pick the event time zone.');
  if (e.fields && e.fields.length === 0) p.push('An event needs at least one field.');
  if (e.fields) {
    const ids = new Set<string>();
    for (const f of e.fields) {
      if (!/^[a-z0-9][a-z0-9-]{0,15}$/.test(f.fieldId)) p.push(`Field id "${f.fieldId}" must be lowercase letters, digits, or dashes.`);
      if (ids.has(f.fieldId)) p.push(`Two fields share the id "${f.fieldId}".`);
      ids.add(f.fieldId);
      if (!f.label.trim()) p.push(`Field ${f.fieldId} needs a label.`);
      const twin = e.fields.find((x) => x.label.trim().toLowerCase() === f.label.trim().toLowerCase())!;
      if (f.label.trim() && twin !== f) p.push(`Two fields are called "${twin.label.trim()}". Give each its own name.`);
    }
  }
  return p;
}

/** Turns an event name into a key suggestion, such as "Shop Scrimmage 1" to "shop-scrimmage-1". */
export function suggestEventKey(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

export const HOST_KIND_LABELS: Record<HostKind, string> = {
  groundworkInHouse: 'A Groundwork in-house event (closed, crew and invited teams)',
  groundworkPublic: 'A Groundwork event open to the public',
  teamHostedPractice: 'A practice hosted by a team',
  otherHost: 'An event hosted by someone else',
};
