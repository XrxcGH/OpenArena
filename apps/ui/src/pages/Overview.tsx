import { MATCH_STATE_LABELS, matchShort, modeBadge, matchPace, nextMatch, type MatchRecord } from '@openarena/domain';
import { useDesk } from '../desk.js';
import { fieldSystemLabel } from '../lib/labels.js';
import { openSurface } from '../lib/openSurface.js';
import { dateOf, startOf } from '../lib/time.js';
import { PageHeader } from '../shell/AdminGate.js';
import { ReadinessCard } from '../shell/Readiness.js';
import { Callout, EmptyState, UrlText } from '../shell/pageKit.js';
import { notify } from '../shell/toast.js';
import { useNow } from './allinone/client.js';
import { upcomingStart } from './allinone/console.js';
import type { PageProps } from './index.js';

/** Screens the Overview opens on this computer, in an app window in the desktop app. */
const OPEN_HERE: ReadonlyArray<{ label: string; path: string; perField?: true }> = [
  { label: 'Open audience display', path: '/s/display/', perField: true },
  { label: 'Open field timer', path: '/s/timer/', perField: true },
  { label: 'Open pit display', path: '/s/pit/' },
  { label: 'Open head referee panel', path: '/s/ref/' },
];

export function OverviewPage({ state }: PageProps) {
  const { desk, go } = useDesk();
  const now = useNow(15_000);
  const onField = Object.entries(state.matches.onField).filter(([, key]) => key && state.matches.byKey[key]);
  const listening = desk.lan.endpoints.filter((e) => e.listening);
  const failing = desk.lan.endpoints.find((e) => !e.listening);
  const fields = state.event.settings?.fields ?? desk.event?.fields ?? [];
  const fieldLabel = (id: string) => fields.find((f) => f.fieldId === id)?.label || `Field ${id}`;
  const tz = state.event.settings?.timeZone || desk.event?.timeZone || undefined;
  const qual = state.matches.order.filter((k) => state.matches.byKey[k]?.match.level === 'qualification');
  const played = qual.filter((k) => state.scoring.results[k]).length;
  const next = nextMatch(state);
  // A playoff match past its time, and any match under a delay card, shows the same estimate as Matches and the screens.
  const nextAt = (m: MatchRecord['match']) => {
    const at = m.level === 'playoff' || m.level === 'final' || Date.parse(state.alerts.statusCard?.returnAt ?? '') > now ? (upcomingStart(state, now, m.fieldId, m.matchKey)?.atMs ?? null) : null;
    return at === null ? m.scheduledStart : new Date(at).toISOString();
  };
  const onLaterDay = next !== null && Date.parse(next.match.scheduledStart) > now && dateOf(next.match.scheduledStart, tz) !== dateOf(now, tz);
  const open = (path: string) =>
    void openSurface(path).then((says) => {
      if (says) notify(says, 'err');
    });
  const toDisplays = (
    <button type="button" className="btn" onClick={() => go('displays')}>
      Go to Displays
    </button>
  );
  return (
    <>
      <PageHeader title="Overview" sub="The event at a glance." />
      <div className="cards">
        <ReadinessCard state={state} />
        <div className="cards-stack">
        <section className="card">
          <div className="card-head">Now</div>
          <div className="card-body">
            <dl className="kv">
              <dt>Event</dt>
              <dd>
                {desk.event?.name ? (
                  <>
                    {desk.event.name}
                    {desk.event.shortName ? <span className="muted"> {desk.event.shortName}</span> : null}
                  </>
                ) : (
                  'Not set up yet'
                )}
              </dd>
              <dt>Field system</dt>
              <dd>
                <span className="badge info">{modeBadge(state.mode.fieldMode, fieldSystemLabel(desk, state.mode.fieldSystem))}</span>
              </dd>
              <dt>On the field</dt>
              <dd>
                {onField.length === 0
                  ? 'No match is loaded yet.'
                  : onField.map(([field, key]) => `${fieldLabel(field)}: ${matchShort(state.matches.byKey[key!]!.match)}, ${MATCH_STATE_LABELS[state.matches.byKey[key!]!.state].toLowerCase()}`).join('. ')}
              </dd>
              <dt>Next match</dt>
              <dd>
                {qual.length === 0
                  ? 'No schedule published yet.'
                  : next
                    ? `${[`${matchShort(next.match)} at ${startOf(nextAt(next.match), tz, now)}`, onLaterDay ? null : matchPace(next.match, state.mode.fieldMode, now)].filter(Boolean).join(', ')}`
                    : 'Every scheduled match is played.'}
              </dd>
              <dt>Teams</dt>
              <dd>{desk.teams.length}</dd>
              <dt>Qualification results</dt>
              <dd>{`${played} of ${qual.length} played`}</dd>
            </dl>
          </div>
        </section>
        <section className="card">
          <div className="card-head">Tablets and screens</div>
          <div className="card-body">
            {desk.simulation ? (
              <EmptyState compact icon="displays" title="This computer only">
                A simulation never opens a network. Open its screens here or from the control page.
              </EmptyState>
            ) : desk.lan.endpoints.length === 0 ? (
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
            <div className="actions" aria-label="Open on this computer" style={{ marginTop: 'var(--space-3)' }}>
              {OPEN_HERE.flatMap((o) =>
                // Without a field, a screen shows whichever field has a match.
                o.perField && fields.length > 1 ? fields.map((f) => ({ label: `${o.label}, ${fieldLabel(f.fieldId)}`, path: `${o.path}?field=${encodeURIComponent(f.fieldId)}` })) : [o],
              ).map((o) => (
                <button key={o.path} type="button" className="btn" onClick={() => open(o.path)}>
                  {o.label}
                </button>
              ))}
              <button type="button" className="btn" onClick={() => go('join')}>
                Go to Join codes
              </button>
            </div>
          </div>
        </section>
        </div>
      </div>
    </>
  );
}
