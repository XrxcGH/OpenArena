import { useEffect, useState } from 'react';
import { EMERGENCY_LABELS, message, modeBadge, robotControlBadge } from '@fieldside/domain';
import { fetchState, fetchVersion, type CoreStatus } from './api.js';
import { PAGES } from './pages/index.js';

const POLL_MS = 1000;

export function App() {
  const [status, setStatus] = useState<CoreStatus>({ kind: 'connecting' });
  const [pageId, setPageId] = useState(PAGES[0]!.id);

  useEffect(() => {
    let cancelled = false;
    let version = '';
    const tick = async () => {
      try {
        if (!version) version = await fetchVersion();
        const state = await fetchState();
        if (!cancelled) setStatus({ kind: 'up', state, version });
      } catch {
        if (!cancelled) setStatus((s) => (s.kind === 'down' ? s : { kind: 'down', since: Date.now() }));
      }
    };
    void tick();
    const timer = setInterval(tick, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  if (status.kind === 'connecting') {
    return (
      <div className="standby" role="status">
        <h1>{message('surface.connecting').what}</h1>
      </div>
    );
  }
  if (status.kind === 'down') {
    const m = message('ui.coreUnreachable');
    return (
      <div className="standby" role="alert">
        <h1>{m.what}</h1>
        <p>{m.todo}</p>
      </div>
    );
  }

  const { state, version } = status;
  const page = PAGES.find((p) => p.id === pageId) ?? PAGES[0]!;
  const Page = page.component;
  const robot = robotControlBadge(state.robot.setting?.value ?? 'off');
  const emergency = state.alerts.emergency;

  return (
    <div className="shell">
      <header className="topbar">
        <span className="name">Fieldside</span>
        <span className="beta" title="Beta for in-house testing">
          Beta {version}
        </span>
        <span className="spacer" />
        <span className="badge">{modeBadge(state.mode.fieldMode, state.mode.fieldSystem)}</span>
        {robot ? <span className="badge robot">{robot}</span> : null}
        {window.fieldside?.desktop ? (
          <button type="button" onClick={() => void window.fieldside?.desktop?.stop()}>
            Stop Fieldside
          </button>
        ) : null}
      </header>
      {emergency ? (
        <div className="emergency" role="alert">
          {EMERGENCY_LABELS[emergency.kind]}: {emergency.message}
        </div>
      ) : (
        <div />
      )}
      <div className="body">
        <nav className="pages" aria-label="Pages">
          {PAGES.map((p) => (
            <button key={p.id} type="button" aria-current={p.id === page.id ? 'page' : undefined} onClick={() => setPageId(p.id)}>
              {p.label}
            </button>
          ))}
        </nav>
        <main className="page">
          <Page state={state} />
        </main>
      </div>
    </div>
  );
}
