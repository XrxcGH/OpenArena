import type {
  AnyEnvelope,
  DeskCardAnnounced,
  DeskCardDrafted,
  DeskCardRedFirst,
  DeskCardWithdrawn,
  DeskCrewPlaced,
  DeskCrewRotationSet,
  DeskCrewSet,
  DeskFoulChanged,
  DeskFoulCounted,
  DeskFoulEntered,
  DeskFoulRemoved,
  DeskHeadRefereeClaimed,
  DeskHeadRefereeReleased,
  DeskPracticeClosed,
  DeskRefereeVote,
  DeskReviewSubmitted,
  DeskReviewTakenBack,
  MatchLoaded,
  ScoreReviewDecided,
  ScoreScorerCommitted,
} from '@openarena/event-log';
import { crewField, emptyCrew, rotationKind, startingRotation, type CrewFoul, type CrewMatch, type CrewSetup, type CrewSlice, type MatchesSlice } from '@openarena/domain';

const freshMatch = (places: CrewMatch['places'], before?: CrewMatch): CrewMatch => ({
  places: { ...places },
  fouls: [],
  counted: null,
  votes: {},
  redFirst: null,
  submitted: null,
  takenBack: null,
  announced: null,
  replayCause: before?.replayCause ?? null,
  endedAt: null,
});

/** The match with a place's own answer taken back: its calls changed after it gave one. */
function unanswered(m: CrewMatch, placeId: string): CrewMatch {
  const vote = m.votes[placeId]?.vote;
  if (vote !== 'ready' && vote !== 'talk') return m;
  const { [placeId]: _gone, ...votes } = m.votes;
  return { ...m, votes };
}

/**
 * The referee crew. It starts at the first `desk.crew.set`; before that there is no slice at all, so a log without a
 * crew gives the same state as before. `matches` is the state of the matches before this event.
 */
export function crewSlice(slice: CrewSlice | undefined, ev: AnyEnvelope, matches: MatchesSlice): CrewSlice | undefined {
  if (!slice) {
    if (ev.type !== 'desk.crew.set') return undefined;
    slice = emptyCrew();
  }
  const s = slice;
  const matchKey = (ev.data as { matchKey?: string }).matchKey ?? '';
  const change = (f: (m: CrewMatch) => CrewMatch): CrewSlice => {
    const m = s.matches[matchKey];
    return m ? { ...s, matches: { ...s.matches, [matchKey]: f(m) } } : s;
  };
  const changeFoul = (foulId: string, byPlace: string, f: (x: CrewFoul) => CrewFoul) =>
    change((m) => unanswered({ ...m, fouls: m.fouls.map((x) => (x.foulId === foulId ? { ...f(x), changedBy: byPlace } : x)) }, byPlace));

  switch (ev.type) {
    case 'desk.crew.set': {
      const d = ev.data as unknown as DeskCrewSet;
      const setup = d.setup as unknown as CrewSetup;
      const each = <T>(have: Record<string, T>, start: () => T) => Object.fromEntries(setup.fields.map((f) => [f.fieldId, have[f.fieldId] ?? start()]));
      const { movedFrom: before, ...rest } = s;
      const movedFrom = d.moved ? Object.values(s.heads).flatMap((h) => (h ? [h.deviceRef] : [])) : setup.headReferee === 'desk' ? before : undefined;
      return { ...rest, setup, rotation: each(s.rotation, () => startingRotation(ev.program)), sinceMove: each(s.sinceMove, () => ({ qualification: 0, playoff: 0 })), ...(movedFrom ? { movedFrom } : {}) };
    }
    case 'desk.crew.placed': {
      const d = ev.data as unknown as DeskCrewPlaced;
      const next: CrewSlice = { ...s, placed: { ...s.placed, [d.fieldId]: d.places } };
      if (d.cause === 'swap') return next;
      const { [d.fieldId]: _done, ...due } = s.moveDue ?? {};
      if (Object.keys(due).length > 0) next.moveDue = due;
      else delete next.moveDue;
      return { ...next, sinceMove: { ...s.sinceMove, [d.fieldId]: { qualification: 0, playoff: 0 } } };
    }
    case 'desk.crew.rotationSet': {
      const d = ev.data as unknown as DeskCrewRotationSet;
      return { ...s, rotation: { ...s.rotation, [d.fieldId]: { qualification: d.qualification, playoff: d.playoff, ...(d.direction ? { direction: d.direction } : {}) } } };
    }
    case 'desk.headReferee.claimed': {
      const d = ev.data as unknown as DeskHeadRefereeClaimed;
      return { ...s, heads: { ...s.heads, [d.fieldId]: { deviceRef: d.deviceRef, at: ev.at } } };
    }
    case 'desk.headReferee.released':
      return { ...s, heads: { ...s.heads, [(ev.data as unknown as DeskHeadRefereeReleased).fieldId]: null } };

    case 'match.loaded': {
      const d = ev.data as unknown as MatchLoaded;
      if (!crewField(s.setup, d.fieldId)) return s;
      return { ...s, matches: { ...s.matches, [matchKey]: freshMatch(s.placed[d.fieldId] ?? {}, d.isReplay ? s.matches[matchKey] : undefined) } };
    }
    case 'match.ended':
    case 'desk.match.resumed':
      return change((m) => ({ ...m, endedAt: ev.at }));
    case 'match.posted': {
      const record = matches.byKey[matchKey];
      const kind = record ? rotationKind(record.match.level) : null;
      const count = record && s.sinceMove[record.match.fieldId];
      // A match counts once, at its first post.
      if (!record || !kind || !count || record.state !== 'committed') return s;
      const { fieldId } = record.match;
      const n = count[kind] + 1;
      const every = s.rotation[fieldId]?.[kind] ?? 0;
      return { ...s, sinceMove: { ...s.sinceMove, [fieldId]: { ...count, [kind]: n } }, ...(every > 0 && n >= every ? { moveDue: { ...s.moveDue, [fieldId]: true as const } } : {}) };
    }
    case 'desk.practice.closed': {
      if ((ev.data as unknown as DeskPracticeClosed).outcome !== 'discarded') return s;
      const { [matchKey]: _match, ...rest } = s.matches;
      return { ...s, matches: rest, cards: Object.fromEntries(Object.entries(s.cards).filter(([, c]) => c.matchKey !== matchKey)) };
    }

    case 'desk.foul.entered': {
      const { startedAt: _at, matchKey: _key, ...d } = ev.data as unknown as DeskFoulEntered;
      return change((m) => (m.fouls.some((f) => f.foulId === d.foulId) ? m : unanswered({ ...m, fouls: [...m.fouls, { ...d, version: 1, removed: false, changedBy: null, at: ev.at }] }, d.placeId)));
    }
    case 'desk.foul.changed': {
      const d = ev.data as unknown as DeskFoulChanged;
      return changeFoul(d.foulId, d.byPlace, (f) => ({ ...f, version: d.version, side: d.side, kind: d.kind, team: d.team, rule: d.rule }));
    }
    case 'desk.foul.removed': {
      const d = ev.data as unknown as DeskFoulRemoved;
      return changeFoul(d.foulId, d.byPlace, (f) => ({ ...f, version: d.version, removed: d.removed }));
    }
    case 'desk.foul.counted':
      return change((m) => ({ ...m, counted: (ev.data as unknown as DeskFoulCounted).counts }));
    case 'desk.referee.vote': {
      const d = ev.data as unknown as DeskRefereeVote;
      return change((m) => {
        const { [d.placeId]: _before, ...votes } = m.votes;
        return { ...m, votes: d.vote === 'waiting' ? votes : { ...votes, [d.placeId]: { vote: d.vote, byPlace: d.byPlace, at: ev.at } } };
      });
    }
    case 'score.scorer.committed': {
      const p = (ev.data as unknown as ScoreScorerCommitted).pack as { stationId?: string; final?: boolean } | undefined;
      return p?.final === true || !p?.stationId ? s : change((m) => unanswered(m, p.stationId!));
    }

    case 'desk.card.drafted': {
      const { atDesk: _desk, byRole: _role, ...d } = ev.data as unknown as DeskCardDrafted;
      const before = s.cards[d.cardId];
      const order = before?.order ?? Object.values(s.cards).reduce((n, c) => Math.max(n, c.order), 0) + 1;
      // A card changed in its rule or team is still the card of that moment.
      const when = before && !before.withdrawn && before.side === d.side && before.card === d.card ? { matchClock: before.matchClock, startedAt: before.startedAt ?? null } : {};
      return { ...s, cards: { ...s.cards, [d.cardId]: { ...d, ...when, order, withdrawn: null, at: ev.at } } };
    }
    case 'desk.card.withdrawn': {
      const d = ev.data as unknown as DeskCardWithdrawn;
      const card = s.cards[d.cardId];
      return card ? { ...s, cards: { ...s.cards, [d.cardId]: { ...card, withdrawn: { reason: d.reason, at: ev.at } } } } : s;
    }
    case 'desk.card.redFirst':
      return change((m) => ({ ...m, redFirst: (ev.data as unknown as DeskCardRedFirst).first }));
    case 'desk.card.announced':
      return change((m) => ({ ...m, announced: { fingerprint: (ev.data as unknown as DeskCardAnnounced).fingerprint, at: ev.at } }));

    case 'desk.review.submitted':
      return change((m) => ({ ...m, submitted: { fingerprint: (ev.data as unknown as DeskReviewSubmitted).fingerprint, at: ev.at }, takenBack: null }));
    case 'desk.review.takenBack': {
      const d = ev.data as unknown as DeskReviewTakenBack;
      return change((m) => ({ ...m, submitted: null, takenBack: { cause: d.cause, reason: d.reason ?? null, text: d.text ?? null, at: ev.at } }));
    }
    case 'score.review.decided': {
      const d = ev.data as unknown as ScoreReviewDecided;
      if (d.decision === 'replay') return change((m) => ({ ...m, submitted: null, replayCause: d.cause ?? null }));
      if (d.decision === 'approved') return change((m) => ({ ...m, postedFouls: m.fouls }));
      if (d.decision !== 'returned') return s;
      // Sent back to the scorers: a place that also scores has to send its boxes again, so it answers again.
      return change((m) => {
        const field = crewField(s.setup, matches.byKey[matchKey]?.match.fieldId ?? '');
        return (field?.places ?? []).filter((p) => p.boxes.length > 0).reduce((x, p) => unanswered(x, p.placeId), m);
      });
    }
    case 'score.final':
      // The score has them now.
      return change(({ postedFouls: _saved, ...m }) => m);
    default:
      return s;
  }
}
