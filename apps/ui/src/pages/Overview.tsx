import { STATE_WORDS, modeBadge } from '@fieldside/domain';
import type { PageProps } from './index.js';

export function OverviewPage({ state }: PageProps) {
  const onField = Object.entries(state.matches.onField).filter(([, key]) => key);
  return (
    <>
      <h2>Overview</h2>
      <dl className="facts">
        <dt>Event</dt>
        <dd>{state.meta.eventKey ?? 'Not set up yet'}</dd>
        <dt>Field system mode</dt>
        <dd>{modeBadge(state.mode.fieldMode, state.mode.fieldSystem)}</dd>
        <dt>Log</dt>
        <dd>
          {state.meta.stream} at {state.meta.lastSeq}
        </dd>
        <dt>Matches known</dt>
        <dd>{state.matches.order.length}</dd>
        <dt>Results</dt>
        <dd>{Object.keys(state.scoring.results).length}</dd>
        <dt>On the field</dt>
        <dd>
          {onField.length === 0
            ? 'No match is loaded yet.'
            : onField.map(([field, key]) => `${field}: ${key} (${STATE_WORDS[state.matches.byKey[key!]!.state]})`).join(', ')}
        </dd>
      </dl>
    </>
  );
}
