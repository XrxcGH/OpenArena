import { STATE_WORDS, isPracticeMatch, matchName, modeBadge } from '@openarena/domain';
import { useDesk } from '../desk.js';
import { fieldSystemLabel } from '../lib/labels.js';
import { PageHeader } from '../shell/AdminGate.js';
import { Callout, EmptyState, UrlText } from '../shell/pageKit.js';
import type { PageProps } from './index.js';

export function OverviewPage({ state }: PageProps) {
  const { desk, go } = useDesk();
  const onField = Object.entries(state.matches.onField).filter(([, key]) => key);
  const listening = desk.lan.endpoints.filter((e) => e.listening);
  const failing = desk.lan.endpoints.find((e) => !e.listening);
  const toDisplays = (
    <button type="button" className="btn" onClick={() => go('displays')}>
      Go to Displays
    </button>
  );
  return (
    <>
      <PageHeader title="Overview" sub="The event at a glance." />
      <div className="cards">
        <section className="card">
          <div className="card-head">Event</div>
          <div className="card-body">
            <dl className="kv">
              <dt>Event key</dt>
              <dd className="mono">{state.meta.eventKey ?? 'Not set up yet'}</dd>
              <dt>Field system mode</dt>
              <dd>
                <span className="badge info">{modeBadge(state.mode.fieldMode, fieldSystemLabel(desk, state.mode.fieldSystem))}</span>
              </dd>
              <dt>Teams</dt>
              <dd className="mono">{desk.teams.length}</dd>
              <dt>Matches known</dt>
              <dd className="mono">{state.matches.order.filter((k) => !isPracticeMatch(state.matches.byKey[k]!.match)).length}</dd>
              <dt>Results</dt>
              <dd className="mono">{Object.keys(state.scoring.results).filter((k) => !isPracticeMatch(state.matches.byKey[k]?.match ?? { level: '' })).length}</dd>
              <dt>On the field</dt>
              <dd>
                {onField.length === 0
                  ? 'No match is loaded yet.'
                  : onField.map(([field, key]) => `${field}: ${matchName(state.matches.byKey[key!]!.match)} (${STATE_WORDS[state.matches.byKey[key!]!.state]})`).join(', ')}
              </dd>
              <dt>Log</dt>
              <dd className="mono">
                {state.meta.stream} at {state.meta.lastSeq}
              </dd>
            </dl>
          </div>
        </section>
        <section className="card">
          <div className="card-head">Tablets and screens</div>
          <div className="card-body">
            {desk.lan.endpoints.length === 0 ? (
              <EmptyState compact icon="displays" title="Serving this computer only" actions={toDisplays}>
                Pick the event network on the Displays page to open OpenArena on tablets and screens.
              </EmptyState>
            ) : (
              <>
                {/* A picked network that is not serving says why here, not the setup advice for a network never picked. */}
                {listening.length === 0 && failing ? <Callout kind="err">{failing.problem}</Callout> : null}
                {listening.map((e) => (
                  <p key={e.url} className="big-url sm">
                    <UrlText url={e.url} />
                  </p>
                ))}
                <div className="actions">{toDisplays}</div>
              </>
            )}
          </div>
        </section>
      </div>
    </>
  );
}
