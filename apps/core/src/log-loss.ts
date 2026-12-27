/**
 * What people decided about results that the event log lost: to play on without them, or that they are lost for good.
 * Kept in the log as a settings change (section `logLoss`), which every earlier version reads and ignores.
 */

import type { AnyEnvelope } from '@openarena/event-log';
import { andList, lossAsks, says, type LogDamage, type Yes, type YesWho } from '@openarena/domain';
import type { ApiRoute } from './allinone/api.js';

export const LOSS_SECTION = 'logLoss';

interface Choice {
  section: string;
  action: 'goOn' | 'lost';
  losses: Array<{ file: string; lastGoodSeq: number; matches: string[] }>;
  /** Who said that they are lost (two-yes.ts). */
  yes?: Record<YesWho, Yes>;
}

/** The losses with what was decided about each. A result that goes missing after a decision is a new loss, so it warns again. */
export function withChoices(losses: LogDamage[], entries: () => readonly AnyEnvelope[]): LogDamage[] {
  if (losses.length === 0) return losses;
  const choices = entries().flatMap((e) => (e.type === 'desk.config.changed' && (e.data as { section?: unknown }).section === LOSS_SECTION ? [e.data as unknown as Choice] : []));
  if (choices.length === 0) return losses;
  return losses.map((d) => {
    const about = (action: Choice['action']) => choices.some((c) => c.action === action && c.losses.some((l) => l.file === d.file && l.lastGoodSeq === d.lastGoodSeq && (d.missingMatches ?? []).every((m) => l.matches.includes(m))));
    const lost = about('lost');
    return { ...d, ...(lost ? { confirmedLost: true } : {}), ...(lost || about('goOn') ? { goOn: true } : {}) };
  });
}

/** The question before a start while a restore would still bring results back or nobody has looked at the loss, or null. */
export function lossQuestion(losses: readonly LogDamage[]): string | null {
  const open = losses.filter(lossAsks);
  if (open.length === 0) return null;
  const matches = [...new Set(open.flatMap((d) => d.missingMatches ?? []))];
  const what = matches.length > 0 ? says('log.askMissing').replace('{matches}', () => andList(matches)) : says('log.askDamaged');
  return `${what} ${says(open.some((d) => d.backup) ? 'log.askBackup' : open.some((d) => d.backupsUnread) ? 'log.askUnread' : 'log.askPaper')}`;
}

export interface LossDeps {
  losses: () => LogDamage[];
  log: (data: Choice & { byRole: string }) => void;
}

export const LOSS_API_ROUTES: ApiRoute[] = [
  {
    method: 'POST',
    path: '/api/log/loss',
    roles: ['desk', 'admin', 'official'],
    loopbackOnly: false,
    says: 'Records that the event goes on without lost results.',
    handle: (d, c) => {
      const { action } = c.body;
      const loss = d.loss;
      if (action === 'lost') return { status: 409, body: { ok: false, says: 'The event lead and the head referee say together that results are lost.' } };
      if (!loss || action !== 'goOn') return { status: 400, body: { ok: false, says: 'Choose to go on without the lost results.' } };
      const losses = loss.losses().map((l) => ({ file: l.file, lastGoodSeq: l.lastGoodSeq, matches: l.missingMatches ?? [] }));
      if (losses.length > 0) loss.log({ section: LOSS_SECTION, action, losses, byRole: c.actor.roles[0] ?? 'desk' });
      return { status: 200, body: { ok: true } };
    },
  },
];
