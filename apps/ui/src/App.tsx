import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BETA_LABEL,
  EMERGENCY_DEFAULT_TEXT,
  EMERGENCY_LABELS,
  PRODUCT_NAME,
  ROLE_LABELS,
  message,
  modeBadge,
  robotControlBadge,
  says,
  type DeskInfo,
  type EmergencyKind,
  type OpenArenaState,
} from '@openarena/domain';
import { fetchState, type CoreStatus } from './api.js';
import { DeskContext, fetchDesk, post, useDesk, type DeskContextValue } from './desk.js';
import { fieldSystemLabel } from './lib/labels.js';
import { PAGES, PAGE_SECTIONS } from './pages/index.js';
import { stopAll } from './pages/robotApi.js';
import { GroundworkMark } from './shell/brand.js';
import { Icon } from './shell/icons.js';
import { Modal, Problems } from './shell/Modal.js';
import { Wizard } from './wizard/Wizard.js';

const POLL_MS = 1000;
const DESK_POLL_MS = 3000;

type Theme = 'dark' | 'light';
interface ToastItem {
  id: number;
  text: string;
  kind: 'ok' | 'err' | 'info';
}

function readTheme(): Theme {
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}

function applyTheme(theme: Theme): void {
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.style.colorScheme = theme;
  try {
    localStorage.setItem('openarena.theme', theme);
  } catch {
    // Private mode: the choice lasts for this window only.
  }
  void window.openarena?.desktop?.setTheme?.(theme);
}

export function App() {
  const [status, setStatus] = useState<CoreStatus>({ kind: 'connecting' });
  const [desk, setDesk] = useState<DeskInfo | null>(null);
  const [pageId, setPageId] = useState(PAGES[0]!.id);
  const [theme, setTheme] = useState<Theme>(readTheme);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [emergencyOpen, setEmergencyOpen] = useState<null | 'raise' | 'clear'>(null);
  const [now, setNow] = useState(() => new Date());
  const toastId = useRef(0);

  useEffect(() => {
    const bridge = window.openarena?.desktop;
    if (bridge) document.documentElement.classList.add(bridge.platform === 'darwin' ? 'desktop-mac' : 'desktop-win');
    void bridge?.setTheme?.(readTheme());
  }, []);

  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      try {
        const state = await fetchState();
        if (!cancelled) setStatus((s) => ({ kind: 'up', state, version: s.kind === 'up' ? s.version : '' }));
      } catch {
        if (!cancelled) setStatus((s) => (s.kind === 'down' ? s : { kind: 'down', since: Date.now() }));
      }
      if (!cancelled) setNow(new Date());
    };
    void tick();
    const timer = setInterval(tick, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      setDesk(await fetchDesk());
    } catch {
      // The state poll shows the core as unreachable; keep the last desk info.
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), DESK_POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const toast = useCallback((text: string, kind: 'ok' | 'err' | 'info' = 'ok') => {
    const id = ++toastId.current;
    setToasts((t) => [...t.slice(-3), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'err' ? 9000 : 5000);
  }, []);

  const restartCore = useCallback(async () => {
    const bridge = window.openarena?.desktop;
    if (bridge?.restartCore) {
      toast('Restarting the OpenArena core. Screens keep their last picture.', 'info');
      await bridge.restartCore();
    } else {
      toast('Stop the OpenArena core and start it again to use the new settings.', 'info');
    }
  }, [toast]);

  const ctx = useMemo<DeskContextValue | null>(() => (desk ? { desk, refresh, toast, restartCore, go: setPageId } : null), [desk, refresh, toast, restartCore]);

  const state = status.kind === 'up' ? status.state : null;

  let body;
  if (status.kind === 'down') {
    const m = message('ui.coreUnreachable');
    body = (
      <div className="standby" role="alert">
        <h1>{m.what}</h1>
        <p>{m.todo}</p>
      </div>
    );
  } else if (!state || !desk) {
    body = (
      <div className="standby" role="status">
        <h1>{message('surface.connecting').what}</h1>
        <div className="spinner" aria-hidden="true" />
      </div>
    );
  } else if (desk.wizard.needed) {
    body = (
      <div className="page-wrap">
        <main className="page" tabIndex={-1}>
          <Wizard />
        </main>
      </div>
    );
  } else {
    const page = PAGES.find((p) => p.id === pageId) ?? PAGES[0]!;
    const Page = page.component;
    body = (
      <div className="app app-body">
        <nav className="nav" aria-label="Pages">
          {PAGE_SECTIONS.map((section) => (
            <div className="nav-section" key={section}>
              <div className="nav-section-title">{section}</div>
              {PAGES.filter((p) => (p.section ?? PAGE_SECTIONS[0]) === section).map((p) => (
                <button key={p.id} type="button" className={`nav-item${p.id === page.id ? ' active' : ''}`} aria-current={p.id === page.id ? 'page' : undefined} onClick={() => setPageId(p.id)}>
                  <span className="nav-icon">
                    <Icon name={p.icon ?? p.id} />
                  </span>
                  <span className="nav-label">{p.label}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="main">
          <EventBar
            state={state}
            desk={desk}
            now={now}
            theme={theme}
            onTheme={() => {
              const next = theme === 'dark' ? 'light' : 'dark';
              applyTheme(next);
              setTheme(next);
            }}
            onEmergency={() => setEmergencyOpen(state.alerts.emergency ? 'clear' : 'raise')}
          />
          <EmergencyStrip state={state} onClear={() => setEmergencyOpen('clear')} />
          {desk.lan.restartNeeded ? (
            <div className="desk-status-card" role="status">
              <span>{says('setup.restartNeeded')}</span>
              <button type="button" className="btn" onClick={() => void restartCore()}>
                Restart the core now
              </button>
            </div>
          ) : null}
          <div className="page-wrap">
            <main className="page page-anim" key={page.id} tabIndex={-1}>
              <Page state={state} />
            </main>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="shell">
      <TitleBar />
      {ctx ? (
        <DeskContext.Provider value={ctx}>
          {body}
          {emergencyOpen && state ? <EmergencyDialog mode={emergencyOpen} state={state} onClose={() => setEmergencyOpen(null)} /> : null}
        </DeskContext.Provider>
      ) : (
        body
      )}
      <div className={`toast-lane${toasts.length ? ' open' : ''}`} aria-live="polite">
        <div className="toast-lane-clip">
          <div className="toast-stack">
            {toasts.map((t) => (
              <div key={t.id} className={`toast ${t.kind}`} role={t.kind === 'err' ? 'alert' : 'status'}>
                <span className="toast-icon" aria-hidden="true">
                  {t.kind === 'ok' ? '✓' : t.kind === 'err' ? '!' : 'i'}
                </span>
                <div className="toast-body">{t.text}</div>
                <button type="button" className="toast-close" aria-label="Dismiss" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}>
                  ×
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
      <StatusBar status={status} desk={desk} />
    </div>
  );
}

function TitleBar() {
  return (
    <header className="titlebar">
      <div className="tb-left">
        <GroundworkMark className="tb-mark" />
        <span className="tb-app">{PRODUCT_NAME}</span>
        <span className="tb-beta">{BETA_LABEL}</span>
      </div>
      <div className="spacer" />
    </header>
  );
}

function EventBar({ state, desk, now, theme, onTheme, onEmergency }: { state: OpenArenaState; desk: DeskInfo; now: Date; theme: Theme; onTheme: () => void; onEmergency: () => void }) {
  const event = desk.event;
  const mode = state.mode.fieldMode ?? event?.fieldSystemMode ?? null;
  const tz = event?.timeZone || undefined;
  const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', ...(tz ? { timeZone: tz } : {}) }).format(now);
  const emergencyUp = Boolean(state.alerts.emergency);
  const robotSetting = state.robot.setting?.value ?? 'off';
  const robotBadge = robotControlBadge(robotSetting);
  const robotLive = robotSetting !== 'off' || desk.app.experimental.ftcRobotControlUnverified;
  const { toast } = useDesk();
  return (
    <div className="connbar">
      <div className="connbar-group">
        <strong className="truncate" style={{ maxWidth: 280 }}>
          {event?.name || 'No event yet'}
        </strong>
        {event?.eventKey ? <span className="chip">{event.eventKey}</span> : null}
      </div>
      <span className="sep" />
      <span className={`badge mode-badge ${mode === 'allInOne' ? 'info' : mode === 'linked' ? 'ok' : 'warn'}`} title="Field system mode">
        {modeBadge(mode, fieldSystemLabel(desk, state.mode.fieldSystem ?? event?.fieldSystemSource))}
      </span>
      {robotBadge ? (
        <span className="badge warn" title="FTC robot control is experimental and unverified">
          {robotBadge}
        </span>
      ) : desk.app.experimental.ftcRobotControlUnverified ? (
        <span className="badge warn">Robot control switch: experimental</span>
      ) : null}
      <div className="spacer" />
      {/* Stop All sits beside the emergency control whenever robot control could be live. It never asks to confirm. */}
      <div className="connbar-group" data-slot="stop-all">
        {robotLive ? (
          <button
            type="button"
            className="btn stop"
            onClick={() =>
              void stopAll().then((r) => {
                if (r.refused.length > 0) for (const why of r.refused) toast(why, 'err');
                else toast(r.says, 'info');
              })
            }
          >
            Stop All
          </button>
        ) : null}
      </div>
      <button type="button" className={`btn ${emergencyUp ? 'warn' : 'stop'}`} onClick={onEmergency}>
        {emergencyUp ? 'Clear emergency' : 'Emergency'}
      </button>
      <span className="sep" />
      <span className="connbar-clock" title={tz ? `Event time (${tz})` : "This computer's time"}>
        {clock}
      </span>
      <button type="button" className="btn ghost" aria-label={theme === 'dark' ? 'Use the light theme' : 'Use the dark theme'} title={theme === 'dark' ? 'Light theme' : 'Dark theme'} onClick={onTheme}>
        <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
      </button>
    </div>
  );
}

function EmergencyStrip({ state, onClear }: { state: OpenArenaState; onClear: () => void }) {
  const e = state.alerts.emergency;
  const card = state.alerts.statusCard;
  return (
    <>
      {e ? (
        <div className="desk-emergency" role="alert">
          <span className="kind">{EMERGENCY_LABELS[e.kind]}</span>
          <span>{e.message}</span>
          <span style={{ opacity: 0.8 }}>On every screen since {new Date(e.raisedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
          <button type="button" className="btn" onClick={onClear}>
            Clear banner
          </button>
        </div>
      ) : null}
      {card ? (
        <div className="desk-status-card" role="status">
          <span className="badge info">Status card</span>
          <span>{card.message || card.kind}</span>
        </div>
      ) : null}
    </>
  );
}

const EMERGENCY_KINDS: EmergencyKind[] = ['evacuate', 'shelter', 'medical', 'hold', 'custom'];

function EmergencyDialog({ mode, state, onClose }: { mode: 'raise' | 'clear'; state: OpenArenaState; onClose: () => void }) {
  const { toast } = useDesk();
  const [kind, setKind] = useState<EmergencyKind>('hold');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const submit = async () => {
    setBusy(true);
    const r = mode === 'raise' ? await post('/api/emergency/raise', { kind, message: kind === 'custom' ? text : '', confirm: true }) : await post('/api/emergency/clear', { confirm: true });
    setBusy(false);
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    toast(mode === 'raise' ? 'The emergency banner is on every screen.' : 'The emergency banner is cleared.', 'ok');
    onClose();
  };
  if (mode === 'clear') {
    const e = state.alerts.emergency;
    return (
      <Modal
        title="Clear the emergency banner"
        onClose={onClose}
        busy={busy}
        actions={
          <>
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              Keep it up
            </button>
            <button type="button" className="btn primary" onClick={() => void submit()} disabled={busy}>
              Clear banner
            </button>
          </>
        }
      >
        <Problems items={problems} />
        {e ? (
          <p>
            <strong>{EMERGENCY_LABELS[e.kind]}:</strong> {e.message}
          </p>
        ) : null}
        <p>{says('emergency.confirmClear')}</p>
      </Modal>
    );
  }
  return (
    <Modal
      title="Raise the emergency banner"
      onClose={onClose}
      busy={busy}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn stop" onClick={() => void submit()} disabled={busy}>
            Raise banner
          </button>
        </>
      }
    >
      <Problems items={problems} />
      <p>{says('emergency.confirmRaise')}</p>
      <div className="choice-list" role="radiogroup" aria-label="Kind of emergency">
        {EMERGENCY_KINDS.map((k) => (
          <label key={k} className={`choice${kind === k ? ' selected' : ''}`}>
            <input type="radio" name="emergency-kind" checked={kind === k} onChange={() => setKind(k)} />
            <span>
              <strong>{EMERGENCY_LABELS[k]}</strong>
              <span className="why">{k === 'custom' ? 'One line you type, at most 80 characters.' : EMERGENCY_DEFAULT_TEXT[k]}</span>
            </span>
          </label>
        ))}
      </div>
      {kind === 'custom' ? (
        <div className="field-row" style={{ marginTop: 12 }}>
          <label htmlFor="emergency-text">Banner text</label>
          <input id="emergency-text" className="input" maxLength={80} value={text} onChange={(e) => setText(e.target.value)} />
        </div>
      ) : null}
    </Modal>
  );
}

function StatusBar({ status, desk }: { status: CoreStatus; desk: DeskInfo | null }) {
  const up = status.kind === 'up';
  const tone = up ? 'ok' : status.kind === 'down' ? 'err' : 'warn';
  const listening = desk?.lan.endpoints.filter((e) => e.listening) ?? [];
  const role = desk?.session ? ROLE_LABELS[desk.session.role] : null;
  return (
    <footer className="statusbar">
      <div className="statusbar-cell">
        <span className={`dot ${tone}`} aria-hidden="true" />
        <span className={`statusbar-conn ${tone}`}>{up ? 'Core running' : status.kind === 'down' ? 'Core unreachable' : 'Connecting'}</span>
        {desk?.health.restarts ? <span className="statusbar-text">Restarted {desk.health.restarts} times in 10 minutes</span> : null}
      </div>
      <div className="statusbar-cell statusbar-center">
        <span className="statusbar-text">{listening.length > 0 ? `Tablets: ${listening.map((e) => e.url).join(', ')}` : 'Serving this computer only'}</span>
      </div>
      <div className="statusbar-cell statusbar-right" style={{ justifyContent: 'flex-end', gap: 16 }}>
        {up && status.state.meta.lastSeq ? <span className="statusbar-text mono">Log {status.state.meta.lastSeq}</span> : null}
        {role ? <span className="statusbar-text">Signed in: {role}</span> : null}
        <span className="statusbar-text mono">{desk?.version ?? ''}</span>
      </div>
    </footer>
  );
}
