import { useCallback, useEffect, useMemo, useState } from 'react';
import { message, robotsMayRun, type DeskInfo } from '@openarena/domain';
import { pollState, type CoreStatus } from './api.js';
import { DeskContext, fetchDesk, type DeskContextValue } from './desk.js';
import { EventFlow, type EventRequest } from './events/EventDialogs.js';
import { EventsHome } from './events/EventsHome.js';
import { eventMenuItems } from './events/menu.js';
import { restartFromBrowser } from './events/eventsApi.js';
import { windowTitle } from './lib/backupCompare.js';
import { coreNow } from './lib/coreClock.js';
import { requestPractice } from './lib/practice.js';
import { printPage } from './lib/printTab.js';
import { signInAskStore } from './lib/signInAsk.js';
import { useStore } from './lib/store.js';
import { setUiScale, stepUiScale, useUiScale } from './lib/uiScale.js';
import { HOME_PAGE, PAGES } from './pages/index.js';
import { SignInAsk } from './shell/AdminGate.js';
import { EmergencyDialog, EmergencyStrip, NotAnswering, StatusCardDialog } from './shell/alerts.js';
import { setMode, syncDesktopAppearance, useAppearance } from './shell/appearance.js';
import { CallStrip } from './shell/Calls.js';
import { ClockBackNotice } from './shell/ClockBack.js';
import { EventBar } from './shell/EventBar.js';
import { DialogFault, Fault, PageFault } from './shell/Fault.js';
import { LogLossAsk, LogLossNotice } from './shell/LogLoss.js';
import { FieldKeys } from './shell/FieldKeys.js';
import { Icon } from './shell/icons.js';
import { buildMenus } from './shell/menus.js';
import { setNavCollapsed, useNarrowWindow, useNavCollapsed } from './shell/navCollapse.js';
import { SideNav } from './shell/SideNav.js';
import { restartNoticeText, restartWaits } from './shell/status.js';
import { StatusBar } from './shell/StatusBar.js';
import { pressStopAll } from './shell/stopPress.js';
import { StopWaiting } from './shell/StopWaiting.js';
import { TitleBar } from './shell/TitleBar.js';
import { ERROR_MS, notify, ToastHost } from './shell/toast.js';
import { Wizard } from './wizard/Wizard.js';

const POLL_MS = 1000;
const DESK_POLL_MS = 3000;

export function App() {
  const [status, setStatus] = useState<CoreStatus>({ kind: 'connecting' });
  const [desk, setDesk] = useState<DeskInfo | null>(null);
  const [pageId, setPageId] = useState(() => printPage() ?? HOME_PAGE);
  const { mode: theme, colors } = useAppearance();
  const [emergencyOpen, setEmergencyOpen] = useState<null | 'raise' | 'clear'>(null);
  const [cardOpen, setCardOpen] = useState(false);
  const [eventRequest, setEventRequest] = useState<EventRequest | null>(null);
  // One function for the dialog's life, so a live update never moves the focus back to Cancel.
  const closeEventFlow = useCallback(() => setEventRequest(null), []);
  const [now, setNow] = useState(() => new Date(coreNow()));
  const scale = useUiScale();
  const collapsedPref = useNavCollapsed();
  const narrow = useNarrowWindow();
  const signInAsked = useStore(signInAskStore) !== null;
  const [narrowOpen, setNarrowOpen] = useState(false);
  const collapsed = narrow ? !narrowOpen : collapsedPref;
  const overlay = narrow && narrowOpen;

  useEffect(() => {
    const bridge = window.openarena?.desktop;
    if (bridge) document.documentElement.classList.add(bridge.platform === 'darwin' ? 'desktop-mac' : 'desktop-win');
    syncDesktopAppearance();
  }, []);

  // The desktop app saves every export without asking where, so say where it went.
  useEffect(
    () =>
      window.openarena?.desktop?.onSaved?.((f) => {
        if (f.ok) notify(`${f.name} is saved in ${f.folder}.`, 'ok', ERROR_MS, { label: 'Open folder', onSelect: () => void window.openarena?.desktop?.showSaved?.(f.path) });
        else notify(`${f.name} was not saved in ${f.folder}. Free disk space or check the drive, then try again.`, 'err');
      }),
    [],
  );

  useEffect(() => {
    if (!narrow) setNarrowOpen(false);
  }, [narrow]);

  useEffect(() => {
    return pollState(setStatus, () => setNow(new Date(coreNow())), POLL_MS);
  }, []);

  const refresh = useCallback(async () => {
    try {
      // A question that is never answered must not be the last one.
      setDesk(await fetchDesk(AbortSignal.timeout(10_000)));
    } catch {
      // The state poll shows the core as unreachable; keep the last desk info.
    }
  }, []);

  useEffect(() => {
    // One question at a time, so a hanging core leaves room for Stop All.
    let asking = false;
    const tick = () => {
      if (asking) return;
      asking = true;
      void refresh().then(() => (asking = false));
    };
    tick();
    const timer = setInterval(tick, DESK_POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const toast = useCallback((text: string, kind: 'ok' | 'err' | 'info' | 'warn' = 'ok') => {
    notify(text, kind);
  }, []);

  // A match clock is running. A restart now would take the core away, and Stop All with it, until the core is back.
  const live = status.kind === 'up' ? status.state : null;
  const matchRunning = live ? Object.values(live.matches.onField).some((k) => k != null && robotsMayRun(live.matches.byKey[k]?.state ?? 'scheduled')) : false;

  const restartCore = useCallback(async () => {
    if (matchRunning) {
      toast('Restart OpenArena after this match ends. Stop All stays on the event bar.', 'warn');
      return;
    }
    const health = await fetchDesk().then(
      (d) => d.health,
      () => null,
    );
    const wait = restartWaits(health);
    if (wait) {
      toast(wait, 'warn');
      return;
    }
    const bridge = window.openarena?.desktop;
    if (bridge?.restartCore) {
      toast('OpenArena restarts. Screens keep their last picture.', 'info');
      await bridge.restartCore();
    } else {
      await restartFromBrowser();
    }
  }, [toast, matchRunning]);

  const go = useCallback(
    (id: string) => {
      setPageId(id);
      if (narrow) setNarrowOpen(false);
    },
    [narrow],
  );

  const ctx = useMemo<DeskContextValue | null>(() => (desk ? { desk, refresh, toast, restartCore, go, matchRunning } : null), [desk, refresh, toast, restartCore, go, matchRunning]);

  const state = status.kind === 'up' ? status.state : null;
  const inShell = Boolean(state && desk && !desk.wizard.needed);
  const page = PAGES.find((p) => p.id === pageId) ?? PAGES.find((p) => p.id === HOME_PAGE)!;

  // UI scale keys: Ctrl+=, Ctrl+-, Ctrl+0.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      // Ctrl+Shift+P: a practice match, from any page.
      if (e.shiftKey && e.key.toLowerCase() === 'p') {
        if (inShell) {
          go('matches');
          requestPractice();
        }
        e.preventDefault();
        return;
      }
      if (e.key === '=' || e.key === '+' || e.code === 'NumpadAdd') setUiScale(stepUiScale(scale, 1));
      else if (e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract') setUiScale(stepUiScale(scale, -1));
      else if (e.key === '0' || e.code === 'Numpad0') setUiScale(1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [scale, inShell, go]);

  // Ctrl+O: open another event, from any screen with the event library.
  const libraryOn = Boolean(desk?.library?.enabled);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'o') return;
      e.preventDefault();
      if (libraryOn) setEventRequest((r) => r ?? { kind: 'open' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [libraryOn]);

  // The window title (taskbar and Alt+Tab).
  const title = windowTitle(desk?.library, inShell ? page.label : '');
  useEffect(() => {
    document.title = title;
  }, [title]);

  const menus = buildMenus({
    inShell,
    theme,
    colors,
    collapsed: collapsedPref,
    scale,
    emergencyUp: Boolean(state?.alerts.emergency),
    matchRunning,
    go,
    setTheme: setMode,
    restartCore,
    openEmergency: setEmergencyOpen,
    openStatusCard: () => setCardOpen(true),
    eventItems: eventMenuItems(desk?.library, setEventRequest),
  });
  const modeWord = state?.mode.fieldMode === 'linked' ? 'Linked' : state?.mode.fieldMode === 'allInOne' ? 'All-in-one' : '';
  const segments = inShell ? [page.label, desk?.event?.shortName || desk?.event?.name || '', modeWord] : [desk?.library?.home ? 'Events' : desk?.wizard.needed ? 'Setup' : ''];

  // Stop All is on every screen. With no state yet (connecting, or the core unreachable) the event bar cannot draw, so this bar carries Stop All alone.
  const standbyStopAll = (
    <div className="connbar" aria-label="Event bar">
      <div className="connbar-fit" />
      <div className="connbar-group connbar-stop-slot" data-slot="stop-all">
        <button type="button" className="btn stop connbar-stop-all" onClick={() => pressStopAll()}>
          <Icon name="stop" size={18} /> Stop All
        </button>
      </div>
    </div>
  );

  const eventBar =
    state && desk ? <EventBar state={state} desk={desk} now={now} theme={theme} onTheme={() => setMode(theme === 'dark' ? 'light' : 'dark')} onEmergency={() => setEmergencyOpen(state.alerts.emergency ? 'clear' : 'raise')} /> : null;

  const silent = status.kind === 'up' && status.waitingSince !== undefined ? <NotAnswering since={status.waitingSince} timeZone={desk?.event?.timeZone} /> : null;

  let body;
  if (status.kind === 'down') {
    const m = message('ui.coreUnreachable');
    body = (
      <>
        {standbyStopAll}
        <div className="standby" role="alert">
          <h1>{m.what}</h1>
          <p>If a robot must stop, stop it by hand now.</p>
          <p>{m.todo}</p>
        </div>
      </>
    );
  } else if (!state || !desk) {
    body = (
      <>
        {standbyStopAll}
        <div className="standby" role="status">
          <h1>{message('surface.connecting').what}</h1>
          <div className="spinner lg show" aria-hidden="true" />
        </div>
      </>
    );
  } else if (desk.library?.home) {
    // The Events home: no event is open. Stop All and Emergency stay on the event bar.
    body = (
      <>
        {eventBar}
        <EmergencyStrip state={state} onClear={() => setEmergencyOpen('clear')} />
        {silent}
        <CallStrip state={state} />
        <div className="page-wrap">
          <main className="page page-anim" tabIndex={-1} aria-label="Events">
            <Fault fallback={(again) => <PageFault again={again} />}>
              <EventsHome onRequest={setEventRequest} />
            </Fault>
          </main>
        </div>
      </>
    );
  } else if (desk.wizard.needed) {
    body = (
      <>
        {eventBar}
        <div className="page-wrap">
          <main className="page page-anim" tabIndex={-1} aria-label="Set up OpenArena">
            <Fault fallback={(again) => <PageFault again={again} />}>
              <Wizard />
            </Fault>
          </main>
        </div>
      </>
    );
  } else {
    const Page = page.component;
    body = (
      <div className={`app app-body${collapsed ? ' nav-collapsed' : ''}${overlay ? ' nav-overlay' : ''}`}>
        <SideNav
          pages={PAGES.filter((p) => !p.shown || p.shown(desk, state))}
          current={page.id}
          collapsed={collapsed}
          overlay={overlay}
          onGo={go}
          onToggle={() => (narrow ? setNarrowOpen((v) => !v) : setNavCollapsed(!collapsedPref))}
          onCloseOverlay={() => setNarrowOpen(false)}
        />
        <div className="main">
          {eventBar}
          <EmergencyStrip state={state} onClear={() => setEmergencyOpen('clear')} />
          {silent}
          <CallStrip state={state} />
          <ClockBackNotice state={state} now={status.kind === 'up' ? status.coreNow : undefined} />
          {desk.lan.restartNeeded ? (
            <div className="desk-status-card" role="status">
              <span className="badge info">Restart</span>
              <span>{restartNoticeText(desk.lan.restartReasons)}</span>
              <button type="button" className="btn small" aria-disabled={matchRunning || undefined} title={matchRunning ? 'Restart after this match ends.' : undefined} onClick={() => void restartCore()}>
                Restart OpenArena now
              </button>
            </div>
          ) : null}
          <div className="page-wrap">
            <main className="page page-anim" key={page.id} tabIndex={-1} aria-label={page.label}>
              <Fault fallback={(again) => <PageFault again={again} />}>
                <LogLossNotice page={page.id} />
                <Page state={state} />
              </Fault>
            </main>
          </div>
          <ToastHost />
          <StatusBar status={status} desk={desk} />
        </div>
      </div>
    );
  }

  return (
    <div className="shell">
      <TitleBar menus={menus} segments={segments} onSettings={() => go('settings')} settingsCurrent={inShell && page.id === 'settings'} modal={emergencyOpen !== null || cardOpen || eventRequest !== null || signInAsked} />
      <StopWaiting />
      {ctx ? (
        <DeskContext.Provider value={ctx}>
          {body}
          <Fault
            fallback={(again) => (
              <DialogFault
                onClose={() => {
                  setEmergencyOpen(null);
                  setCardOpen(false);
                  closeEventFlow();
                  again();
                }}
              />
            )}
          >
            {emergencyOpen && state ? <EmergencyDialog mode={emergencyOpen} state={state} onClose={() => setEmergencyOpen(null)} /> : null}
            {cardOpen ? <StatusCardDialog onClose={() => setCardOpen(false)} /> : null}
            {eventRequest && state && desk ? <EventFlow request={eventRequest} state={state} desk={desk} onClose={closeEventFlow} /> : null}
            <LogLossAsk />
            <SignInAsk />
          </Fault>
          {inShell && state ? <FieldKeys state={state} /> : null}
        </DeskContext.Provider>
      ) : (
        body
      )}
      {inShell ? null : (
        <>
          <ToastHost />
          <StatusBar status={status} desk={desk} />
        </>
      )}
    </div>
  );
}
