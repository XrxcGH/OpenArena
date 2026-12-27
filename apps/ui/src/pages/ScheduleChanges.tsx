import { useState } from 'react';
import {
  NO_SHOW_WORDS,
  ROLE_LABELS,
  SCHEDULE_EDIT_WORDS,
  matchName,
  matchShort,
  scheduleEditTargets,
  teamLabel,
  teamsToPutBack,
  teamsWithRemaining,
  type MatchRecord,
  type NoShowCount,
  type OpenArenaState,
  type Role,
  type ScheduleEdit,
  type ScheduleEditKind,
} from '@openarena/domain';
import { timeOf } from '../lib/time.js';
import { AdminGate } from '../shell/AdminGate.js';
import { useAction } from './allinone/client.js';
import { Labeled, ReplyLine, Section } from './allinone/parts.js';
import { onSeveralDays } from './ScheduleFit.js';

const KIND_OPTIONS: Array<[ScheduleEditKind, string]> = [
  ['swap', 'Swap a team in one match'],
  ['noShow', 'Mark a no-show'],
  ['clearNoShow', 'Clear a no-show'],
  ['withdraw', 'Withdraw a team from its remaining matches'],
  ['putBack', 'Put a withdrawn team back'],
  ['lateTeam', 'Add a late team to remaining matches'],
];

const KIND_HINTS: Record<ScheduleEditKind, string> = {
  swap: 'The match must not be loaded or started. The new team counts toward rankings unless it plays as a surrogate.',
  noShow: 'For a team that did not come to the field. Mark it before the result is committed.',
  clearNoShow: 'Undoes a no-show before the result is committed.',
  withdraw: 'Every match of this team that has not started, or waits for its replay, changes. With a replacement, that team plays in its place. With none, the team is a no-show there that does not count.',
  putBack: 'For a team withdrawn by mistake. It gets back its matches that have not started or wait for their replay, also from a replacement, and it can be in alliance selection again.',
  lateTeam: 'Add the team on Teams first. It takes the place of a withdrawn team or a surrogate in matches that have not started, with time between its matches.',
};

const qualification = (state: OpenArenaState): MatchRecord[] =>
  state.matches.order.map((k) => state.matches.byKey[k]!).filter((r) => r.match.level === 'qualification');

const teamOption = (state: OpenArenaState, t: string): string => `${t} ${teamLabel(state.teams.byNumber[t])}`.trim();

/** The admin's card for changing a published schedule. Every change asks for a reason. */
export function ScheduleChanges({ state }: { state: OpenArenaState }) {
  return (
    <Section title="Change the schedule">
      <AdminGate what="change the published schedule">
        <ChangeForm state={state} />
      </AdminGate>
    </Section>
  );
}

function ChangeForm({ state }: { state: OpenArenaState }) {
  const [kind, setKind] = useState<ScheduleEditKind>('swap');
  const [matchPick, setMatchPick] = useState('');
  const [teamPick, setTeamPick] = useState('');
  const [replacement, setReplacement] = useState('');
  const [surrogate, setSurrogate] = useState(false);
  const [counts, setCounts] = useState<NoShowCount>('zero');
  const [reason, setReason] = useState('');
  const [previewed, setPreviewed] = useState<string | null>(null);
  const preview = useAction();
  const apply = useAction();

  const records = qualification(state);
  const timeZone = state.event.settings?.timeZone || undefined;
  const severalDays = onSeveralDays(records.map((r) => r.match), timeZone);
  const single = kind === 'swap' || kind === 'noShow' || kind === 'clearNoShow';
  const targets = scheduleEditTargets(records, kind);
  const match = single ? targets.find((r) => r.match.matchKey === matchPick) ?? (matchPick ? undefined : targets[0]) : undefined;
  const inMatch = match ? match.match.sides.flatMap((s) => s.teams) : [];
  const noShowsIn = match ? match.match.sides.flatMap((s) => (s.noShows ?? []).map((n) => n.team)) : [];
  const published = new Set(records.flatMap((r) => r.match.sides.flatMap((s) => s.teams)));
  const teamChoices =
    kind === 'clearNoShow'
      ? noShowsIn
      : kind === 'noShow'
        ? inMatch.filter((t) => !noShowsIn.includes(t))
        : kind === 'swap'
          ? inMatch
          : kind === 'withdraw'
            ? teamsWithRemaining(records)
            : kind === 'putBack'
              ? teamsToPutBack(records, state.teams.order, state.schedule.edits)
              : [...state.teams.order.filter((t) => !published.has(t)), ...state.teams.order.filter((t) => published.has(t))];
  // A pick that another desk made impossible is picked again by the person, never by the page.
  const team = teamChoices.includes(teamPick) ? teamPick : teamPick ? '' : (teamChoices[0] ?? '');
  const replacementChoices = state.teams.order.filter((t) => (kind === 'swap' ? !inMatch.includes(t) : t !== team));
  const takesReplacement = kind === 'swap' || kind === 'withdraw';
  const pickedReplacement = replacementChoices.includes(replacement) ? replacement : kind === 'swap' && !replacement ? (replacementChoices[0] ?? '') : '';
  const lostReplacement = replacement !== '' && pickedReplacement === '';
  const offersSurrogate = kind === 'swap' || (kind === 'withdraw' && pickedReplacement !== '');

  const body = {
    kind,
    ...(single && match ? { matchKey: match.match.matchKey } : {}),
    team,
    ...(takesReplacement ? { replacement: pickedReplacement || null } : {}),
    ...(offersSurrogate ? { surrogate } : {}),
    ...(kind === 'noShow' ? { counts } : {}),
    reason: reason.trim(),
  };
  // A preview stands for the change, not the reason, so the reason may be typed after it.
  const bodyKey = JSON.stringify({ ...body, reason: '' });
  const needsPreview = !single;
  const previewOk = preview.reply?.ok === true && previewed === bodyKey;
  const ready = team !== '' && (!single || match !== undefined) && !lostReplacement && reason.trim().length >= 3;
  /** What the page picked first stays picked from here on. */
  const pin = () => {
    if (match) setMatchPick(match.match.matchKey);
    if (team) setTeamPick(team);
    if (pickedReplacement) setReplacement(pickedReplacement);
  };
  const unpin = () => {
    setMatchPick('');
    setTeamPick('');
    setReplacement('');
  };

  const runPreview = async () => {
    pin();
    setPreviewed(bodyKey);
    await preview.run('/api/schedule/edit', { ...body, dryRun: true });
  };
  const runApply = async () => {
    const r = await apply.run('/api/schedule/edit', { ...body, ...(needsPreview ? { seen: (preview.reply?.result as { seen?: number } | undefined)?.seen } : {}) });
    if (r.ok) {
      unpin();
      setReason('');
      setPreviewed(null);
      preview.clear();
    }
  };
  const pickKind = (k: ScheduleEditKind) => {
    setKind(k);
    unpin();
    setPreviewed(null);
    preview.clear();
    apply.clear();
  };

  return (
    <>
      <p className="aio-muted">Every change goes in the log with your reason. Screens show the new teams at once.</p>
      <div className="field-grid">
        <Labeled label="Change">
          <select className="select" value={kind} onChange={(e) => pickKind(e.target.value as ScheduleEditKind)}>
            {KIND_OPTIONS.map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </Labeled>
        {single ? (
          <Labeled label="Match">
            <select className="select" value={match?.match.matchKey ?? ''} onChange={(e) => {
                unpin();
                setMatchPick(e.target.value);
              }}>
              {targets.length === 0 ? <option value="">No match can take this change</option> : !match ? <option value="">Changed meanwhile. Pick again</option> : null}
              {targets.map((r) => (
                <option key={r.match.matchKey} value={r.match.matchKey}>
                  {`${matchName(r.match)}, ${timeOf(r.match.scheduledStart, timeZone, severalDays)}`}
                </option>
              ))}
            </select>
          </Labeled>
        ) : null}
        <Labeled label="Team" wide>
          <select className="select" value={team} onChange={(e) => setTeamPick(e.target.value)}>
            {teamChoices.length === 0 ? <option value="">{kind === 'putBack' ? 'No team is withdrawn' : 'No team'}</option> : !team ? <option value="">Changed meanwhile. Pick again</option> : null}
            {teamChoices.map((t) => (
              <option key={t} value={t}>
                {teamOption(state, t)}
              </option>
            ))}
          </select>
        </Labeled>
        {takesReplacement ? (
          <Labeled label={kind === 'swap' ? 'Plays in its place' : 'Replacement'} wide>
            <select className="select" value={pickedReplacement} onChange={(e) => setReplacement(e.target.value)}>
              {lostReplacement ? <option value="">Changed meanwhile. Pick again</option> : kind === 'withdraw' ? <option value="">No replacement</option> : null}
              {replacementChoices.map((t) => (
                <option key={t} value={t}>
                  {teamOption(state, t)}
                </option>
              ))}
            </select>
          </Labeled>
        ) : null}
        {kind === 'noShow' ? (
          <Labeled label="How it counts">
            <select className="select" value={counts} onChange={(e) => setCounts(e.target.value as NoShowCount)}>
              <option value="zero">As a zero, by the season rules</option>
              <option value="notCounted">Not at all, like a surrogate</option>
            </select>
          </Labeled>
        ) : null}
        <Labeled label="Reason (at least 3 characters)" wide>
          <input className="input" required value={reason} onChange={(e) => {
            pin();
            setReason(e.target.value);
          }} />
        </Labeled>
      </div>
      <p className="aio-muted">{KIND_HINTS[kind]}</p>
      {offersSurrogate ? (
        <label className="checkbox">
          <input type="checkbox" checked={surrogate} onChange={(e) => setSurrogate(e.target.checked)} />
          Plays as a surrogate, so it does not count toward its ranking
        </label>
      ) : null}
      <div className="actions end sc-apply">
        {needsPreview ? (
          <button type="button" className="btn" disabled={preview.busy || team === ''} onClick={() => void runPreview()}>
            Preview
          </button>
        ) : null}
        <button type="button" className="btn primary" disabled={apply.busy || !ready || (needsPreview && !previewOk)} onClick={() => void runApply()}>
          Apply the change
        </button>
      </div>
      {/* A preview stands only for the change it was asked about: a changed form hides it and says why Apply waits. */}
      <ReplyLine reply={previewed === bodyKey ? preview.reply : null} done="Nothing has changed yet." />
      {needsPreview && previewed !== null && previewed !== bodyKey && preview.reply ? <p className="aio-muted">The change is different now. Preview it again.</p> : null}
      <ReplyLine reply={apply.reply} done="Schedule changed." />
    </>
  );
}

function details(e: ScheduleEdit): string {
  if ((e.kind === 'swap' || e.kind === 'withdraw') && e.replacement) return `${e.replacement} in its place${e.surrogate ? ', as a surrogate' : ''}`;
  if (e.kind === 'noShow' && e.counts) return NO_SHOW_WORDS[e.counts];
  if (e.kind === 'withdraw') return 'No-show, does not count';
  if (e.kind === 'putBack') return 'Taking part again';
  if (e.kind === 'lateTeam') return 'Counts toward rankings';
  return '';
}

/** Every change to the published schedule, newest first. Shown only when there is one. */
export function ScheduleChangeLog({ state }: { state: OpenArenaState }) {
  const edits = state.schedule.edits ?? [];
  if (edits.length === 0) return null;
  const short = (k: string): string => {
    const r = state.matches.byKey[k];
    return r ? matchShort(r.match) : k;
  };
  return (
    <Section title="Schedule changes">
      <div className="table-box">
        <table className="table aio">
          <thead>
            <tr>
              <th>When</th>
              <th>Change</th>
              <th>Matches</th>
              <th>Team</th>
              <th>Details</th>
              <th>By</th>
              <th>Reason</th>
            </tr>
          </thead>
          <tbody>
            {[...edits].reverse().map((e) => (
              <tr key={e.seq}>
                <td>{timeOf(e.at, state.event.settings?.timeZone || undefined)}</td>
                <td>{SCHEDULE_EDIT_WORDS[e.kind] ?? e.kind}</td>
                <td className="num">{e.matchKeys.map(short).join(', ')}</td>
                <td className="num">{e.team}</td>
                <td>{details(e)}</td>
                <td>{ROLE_LABELS[e.byRole as Role] ?? e.byRole}</td>
                <td>{e.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}
