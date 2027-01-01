/**
 * The status words Groundwork products share: a noun,
 * a colon, and a lowercase state, always with an icon, so color is never the
 * only cue. Kinetic says "Robot: connected"; OpenArena says "Field: connected".
 */

import { DISK_LOW_BYTES, MATCH_STATE_LABELS, MATCH_STATE_TONE, lossOpen, matchShort, message, says, type DeskInfo, type OpenArenaState, type RestartReason, type SourceState } from '@openarena/domain';
import { coreNow } from '../lib/coreClock.js';
import { eventTimeToIso } from '../lib/time.js';

export type Tone = 'ok' | 'info' | 'warn' | 'err' | 'off';

export interface StatusWord {
  tone: Tone;
  /** A name in icons.tsx. */
  icon: string;
  text: string;
}

const TONE_ICON: Record<Exclude<Tone, 'off'>, string> = { ok: 'check', info: 'dot', warn: 'alert', err: 'x' };

/**
 * The field: in linked mode the field adapter's state; in all-in-one mode the match on the field and what it is
 * doing (OpenArena is the field system then); before setup picks a mode, not set up.
 */
export function fieldStatus(state: OpenArenaState | null, desk: DeskInfo | null): StatusWord {
  const mode = state?.mode.fieldMode ?? desk?.event?.fieldSystemMode ?? null;
  if (mode === 'linked') {
    const row = desk?.sources.find((s) => s.id === 'field');
    return fieldWord(row?.state ?? 'absent');
  }
  if (mode === null) return { tone: 'off', icon: 'power', text: 'Field: not set up' };
  const on = Object.entries(state?.matches.onField ?? {}).find(([, k]) => k && state?.matches.byKey[k]);
  if (!on || !state) return { tone: 'info', icon: 'dot', text: 'Field: no match loaded' };
  const m = state.matches.byKey[on[1]!]!;
  const fields = state.event.settings?.fields ?? desk?.event?.fields ?? [];
  const prefix = fields.length > 1 ? (fields.find((f) => f.fieldId === on[0])?.label ?? on[0]) : 'Field';
  const t = MATCH_STATE_TONE[m.state];
  const tone: Exclude<Tone, 'off'> = t === 'off' ? 'info' : t;
  return { tone, icon: TONE_ICON[tone], text: `${prefix}: ${matchShort(m.match)} ${MATCH_STATE_LABELS[m.state === 'scheduled' ? 'loaded' : m.state].toLowerCase()}` };
}

export function fieldWord(s: SourceState): StatusWord {
  switch (s) {
    case 'live':
      return { tone: 'ok', icon: 'check', text: 'Field: connected' };
    case 'connecting':
      return { tone: 'info', icon: 'clock', text: 'Field: connecting…' };
    case 'stale':
    case 'changed':
      return { tone: 'warn', icon: 'undo', text: 'Field: reconnecting' };
    case 'off':
      return { tone: 'off', icon: 'power', text: 'Field: off' };
    default:
      return { tone: 'err', icon: 'x', text: 'Field: disconnected' };
  }
}

/** The core has not answered for a while: everything on the page is as old as its last answer. */
export const NOT_ANSWERING: StatusWord = { tone: 'err', icon: 'alert', text: 'OpenArena is not answering' };

/** The core link, shown in place of the field while the core cannot be reached. */
export function coreStatus(kind: 'connecting' | 'up' | 'down'): StatusWord {
  if (kind === 'up') return { tone: 'ok', icon: 'check', text: 'OpenArena: connected' };
  if (kind === 'down') return { tone: 'err', icon: 'x', text: 'OpenArena: disconnected' };
  return { tone: 'info', icon: 'clock', text: 'OpenArena: connecting…' };
}

/**
 * Free space as Windows shows it (1024^3 bytes per GB): one decimal under 10 GB, whole numbers above. Null when
 * unknown. A share of the whole drive is the wrong measure for an event log: 4 GB free on a 950 GB drive is "0%".
 */
export function diskFreeText(desk: DeskInfo | null): string | null {
  const f = desk?.health.diskFreeBytes;
  if (f == null) return null;
  const gb = f / 1024 ** 3;
  return `${gb < 10 ? gb.toFixed(1) : Math.round(gb).toLocaleString()} GB`;
}

/** True when free space is under the fixed low line (DISK_LOW_BYTES, 2 GB), the same line on every page. */
export function diskLow(desk: DeskInfo | null): boolean {
  const f = desk?.health.diskFreeBytes;
  return f != null && f < DISK_LOW_BYTES;
}

/** Why a restart must wait, or null. With a log that takes no Stop All or banner change, the core may not start again, and Stop All goes with it. */
export function restartWaits(health: DeskInfo['health'] | null): string | null {
  if (!health?.unsaved) return null;
  return says(health.unsavedKept === false ? 'log.restartLoses' : 'log.restartWaits');
}

/** What each damaged log file means for the results, one sentence pair per file. `open`: only those someone must still act on. */
export function logDamageNotes(desk: DeskInfo | null, open = false): string[] {
  return (desk?.health?.logDamage ?? []).filter((d) => !open || lossOpen(d)).map((d) => {
    const fill = (text: string) => text.replace('{file}', d.file).replace('{seq}', String(d.lastGoodSeq));
    const unread = d.backupsUnread ? [says('log.backupsUnread')] : [];
    if (d.missingThrough === undefined) return [fill(says('log.damaged')), ...unread].join(' ');
    const backup = !d.backup ? null : says(!d.onlyLook ? 'log.missingBackup' : d.missingMatches?.length ? 'log.missingWentOn' : 'log.missingEntered');
    return [
      fill(says(d.parted ? 'log.parted' : 'log.missing')).replace('{through}', String(d.missingThrough)),
      ...(d.missingMatches?.length ? [says('log.missingResults').replace('{matches}', () => d.missingMatches!.join(', '))] : []),
      ...(backup ? [backup.replace('{path}', () => d.backup!.path).replace('{through}', String(d.backup!.throughSeq))] : unread.length ? unread : [says('log.missingNoBackup')]),
      ...(d.backup && !d.onlyLook && d.setupChanged ? [says('log.missingSetup')] : []),
    ].join(' ');
  });
}

/** The short word for a damaged file: of this computer, or of the event. */
export const damagedWord = (file: string): string => (file === 'settings.json' || file === 'library.json' ? 'Settings file damaged' : 'Event file damaged');

/** What each setup file this start found damaged means, one sentence pair per file. */
export function setupRepairNotes(desk: DeskInfo | null): string[] {
  return (desk?.health?.setupRepairs ?? []).map((r) => r.level ? says('setup.levelBack').replaceAll('{was}', r.level.was).replaceAll('{now}', r.level.now) : r.keptAs === null ? says(r.file === 'event.json' ? 'setup.eventMissing' : 'setup.teamsMissing') : says(r.file === 'settings.json' ? 'setup.settingsLost' : r.file === 'library.json' ? 'setup.libraryLost' : r.file === 'event.json' ? 'setup.eventRepaired' : r.fromLog ? 'setup.teamsRepaired' : 'setup.teamsLost').replace('{kept}', r.keptAs));
}

/** The desk plans for a new certificate from this long before it is made, or as soon as it falls before the event ends. */
const CERT_WARN_MS = 30 * 86_400_000;

/** The date by the event's clock. */
export const dayOf = (at: string | number, desk: DeskInfo | null) => new Date(at).toLocaleDateString(undefined, { timeZone: desk?.event?.timeZone || undefined });

/** The sentence for a certificate that took the place of another one. */
const newCertificate = (desk: DeskInfo) => says(desk.lan.tls.authorityWhy === 'upgraded' ? 'net.certUpgraded' : desk.lan.tls.authorityWhy === 'lost' ? 'net.certLost' : 'net.certNew');

/** What the desk must know about the certificate devices install: a new one was made, or one will be soon. Null when nothing. */
export function certificateNote(desk: DeskInfo | null, now = coreNow()): string | null {
  const tls = desk?.lan?.tls;
  if (desk && tls?.authorityReplacedAt) return newCertificate(desk);
  if (tls?.oldAuthorityUntil) return says('net.certOldUntil').replace('{date}', dayOf(tls.oldAuthorityUntil, desk));
  if (tls?.authorityHeld && tls.authorityExpiresAt) return says('net.certHeld').replace('{date}', dayOf(tls.authorityExpiresAt, desk));
  if (!tls?.authorityRenewsAt) return null;
  const renews = Date.parse(tls.authorityRenewsAt);
  const eventEnds = desk?.event?.endDate ? Date.parse(eventTimeToIso(`${desk.event.endDate}T23:59`, desk.event.timeZone || undefined) ?? '') : NaN;
  const soon = renews - now < CERT_WARN_MS || (eventEnds >= now && renews <= eventEnds);
  return soon ? says('net.certRenewsSoon').replace('{date}', dayOf(renews, desk)) : null;
}

export interface DeskFault {
  tone: 'warn' | 'err';
  text: string;
  /** What happened and what to do. */
  says: string;
}

/** Faults of the disk and the certificate that the status bar keeps up until they are over. */
export function deskFaults(desk: DeskInfo | null): DeskFault[] {
  const faults: DeskFault[] = [];
  const damage = logDamageNotes(desk).filter((_n, i) => !desk?.health?.logDamage?.[i]?.confirmedLost);
  if (damage.length > 0) faults.push({ tone: 'err', text: desk?.health?.logDamage?.every((d) => d.parted) ? 'Results missing' : 'Event log damaged', says: damage.join(' ') });
  const repairs = setupRepairNotes(desk);
  if (repairs.length > 0) faults.push({ tone: 'warn', text: desk?.health?.setupRepairs?.some((r) => r.keptAs !== null) ? damagedWord(desk.health.setupRepairs.find((r) => r.keptAs !== null)!.file) : desk?.health?.setupRepairs?.every((r) => r.level) ? 'Event level set back' : 'Event file missing', says: repairs.join(' ') });
  if (desk?.health?.snapshotOk === false) faults.push({ tone: 'warn', text: 'Disk write failed', says: says('log.snapshotFailed') });
  if (desk?.lan?.tls?.authorityReplacedAt) faults.push({ tone: 'warn', text: 'New certificate', says: newCertificate(desk) });
  else if (desk?.lan?.tls?.oldAuthorityUntil) faults.push({ tone: 'warn', text: 'Old certificate', says: certificateNote(desk)! });
  if (desk?.lan?.tls?.oldKeyLeft) faults.push({ tone: 'warn', text: 'Old certificate key', says: says('net.certOldKeyLeft') });
  return faults;
}

/**
 * The restart notice says what changed. One reason: its own two sentences. Several: each change, then one line
 * that says to restart. A core that sends no reasons (an older one) gets the general sentence.
 */
export function restartNoticeText(reasons: readonly RestartReason[] | undefined): string {
  if (!reasons || reasons.length === 0) return says('setup.restartNeeded');
  if (reasons.length === 1) return says(`restart.${reasons[0]!}`);
  return `${reasons.map((r) => message(`restart.${r}`).what).join(' ')} Restart OpenArena between matches to use these changes.`;
}
