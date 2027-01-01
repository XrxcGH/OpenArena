import { useCallback, useEffect, useMemo, useState } from 'react';
import { MAIN_ONLY_SAYS, message, robotsMayRun, type DeskInfo, type OpenArenaState } from '@openarena/domain';
import { SILENT_MS, STATE_NOW_EVENT, ShutError, fetchState, type CoreStatus } from './api.js';
import { DeskContext, fetchDesk, type DeskContextValue } from './desk.js';
import { EventFlow, type EventRequest } from './events/EventDialogs.js';
import { EventsHome } from './events/EventsHome.js';
import { eventMenuItems } from './events/menu.js';
import { restartFromBrowser } from './events/eventsApi.js';
import { windowTitle } from './lib/backupCompare.js';
import { coreNow, followCore } from './lib/coreClock.js';
import { LINK_MS, linkDown, setLinkDown } from './lib/link.js';
import { runningMatches } from './lib/program.js';
import { requestPractice } from './lib/practice.js';
import { printPage } from './lib/printTab.js';
import { signInAskStore } from './lib/signInAsk.js';
import { useStore } from './lib/store.js';
import { setUiScale, stepUiScale, useUiScale } from './lib/uiScale.js';
import { HOME_PAGE, PAGES } from './pages/index.js';
import { SignInAsk } from './shell/AdminGate.js';
import { BannerWaiting, EmergencyDialog, EmergencyStrip, NotAnswering, StatusCardDialog, useBannerGoesOn } from './shell/alerts.js';
import { AutoStrip } from './shell/AutoStrip.js';
import { setMode, syncDesktopAppearance, useAppearance } from './shell/appearance.js';
import { CallStrip } from './shell/Calls.js';
import { ClockBackNotice } from './shell/ClockBack.js';
import { EventBar } from './shell/EventBar.js';
import { Fault, OwnFault, PageFault } from './shell/Fault.js';
import { LogLossAsk, LogLossNotice } from './shell/LogLoss.js';
import { MainOnly } from './shell/MainOnly.js';
import { FieldKeys } from './shell/FieldKeys.js';
import { Icon } from './shell/icons.js';
import { buildMenus } from './shell/menus.js';
import { setNavCollapsed, useNarrowWindow, useNavCollapsed } from './shell/navCollapse.js';
import { SecondDoor } from './shell/SecondDoor.js';
import { SideNav } from './shell/SideNav.js';
import { SimulationBand } from './shell/SimulationBand.js';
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

  useBannerGoesOn();

  const refresh = useCallback(async () => {
    try {
      setDesk(await fetchDesk());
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

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let answered = coreNow();
    let silentTimer: ReturnType<typeof setTimeout> | undefined;
    // One at a time: reads that hang on a dead link must not take every connection the browser has.
    let reading = false;
    let again = false;
    const tick = async () => {
      reading = true;
      const began = performance.now();
      silentTimer = setTimeout(() => setStatus((s) => (s.kind === 'up' ? { ...s, waitingSince: answered } : s)), SILENT_MS);
      try {
        const up = await fetchState();
        clearTimeout(silentTimer);
        if (cancelled) return;
        void followCore(up.coreNow);
        answered = coreNow();
        if (linkDown.get()) {
          setLinkDown(false);
          // The core may be another one now, or have another event open.
          await Promise.race([refresh(), new Promise((done) => setTimeout(done, LINK_MS))]);
          if (cancelled) return;
        }
        setStatus({ kind: 'up', ...up });
      } catch (err) {
        clearTimeout(silentTimer);
        if (cancelled) return;
        const shut = err instanceof ShutError ? err.shut : undefined;
        setLinkDown(true, Boolean(shut));
        setStatus((s) => {
          if (s.kind === 'down' && s.shut?.why === shut?.why && s.shut?.mayStop === shut?.mayStop) return s;
          const { state } = s as { state?: OpenArenaState };
          return { kind: 'down', since: s.kind === 'down' ? s.since : Date.now(), ...(state ? { state } : {}), ...(shut ? { shut } : {}) };
        });
      }
      setNow(new Date(coreNow()));
      reading = false;
      timer = setTimeout(tick, again ? 0 : Math.max(0, POLL_MS - (performance.now() - began)));
      again = false;
    };
    // The answer on its way may be from before what was asked about.
    const now = () => {
      if (reading) again = true;
      else {
        clearTimeout(timer);
        void tick();
      }
    };
    window.addEventListener(STATE_NOW_EVENT, now);
    void tick();
    return () => {
      cancelled = true;
      window.removeEventListener(STATE_NOW_EVENT, now);
      clearTimeout(timer);
      clearTimeout(silentTimer);
    };
  }, [refresh]);

  const toast = useCallback((text: string, kind: 'ok' | 'err' | 'info' | 'warn' = 'ok') => {
    notify(text, kind);
  }, []);

  // A match clock is running. A restart now would take the core away, and Stop All with it, until the core is back.
  const live = status.kind === 'up' ? status.state : null;
  const matchRunning = live ? Object.values(live.matches.onField).some((k) => k != null && robotsMayRun(live.matches.byKey[k]?.state ?? 'scheduled')) : false;
  const running = live ? runningMatches(live) : null;

  const second = Boolean(desk?.secondDesk?.here);
  const restartCore = useCallback(async (restore = false) => {
    if (second) {
      toast(MAIN_ONLY_SAYS, 'info');
      return;
    }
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
    // The core itself restarts for a restore, so a restart it refuses never leaves one waiting for the next close.
    if (bridge?.restartCore && !restore) {
      const r = await bridge.restartCore();
      if (r.ok) toast('OpenArena restarts. Screens keep their last picture.', 'info');
      else toast(r.says, 'err');
    } else {
      await restartFromBrowser(undefined, undefined, restore);
    }
  }, [toast, matchRunning, second]);

  const go = useCallback(
    (id: string) => {
      setPageId(id);
      if (narrow) setNarrowOpen(false);
    },
    [narrow],
  );

  const ctx = useMemo<DeskContextValue | null>(() => (desk ? { desk, refresh, toast, restartCore, go, matchRunning, running } : null), [desk, refresh, toast, restartCore, go, matchRunning, running]);

  // While the link is lost the page stays as it was, out of sight, so nothing typed in it is lost.
  const lost = status.kind === 'down';
  const shut = lost ? status.shut : undefined;
  const state = status.kind === 'connecting' ? null : (status.state ?? null);
  const inShell = Boolean(live && desk && !desk.wizard.needed);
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
    emergencyUp: Boolean(live?.alerts.emergency),
    matchRunning,
    second,
    go,
    setTheme: setMode,
    restartCore,
    openEmergency: setEmergencyOpen,
    openStatusCard: () => setCardOpen(true),
    eventItems: eventMenuItems(desk?.library, setEventRequest),
  });
  const modeWord = live?.mode.fieldMode === 'linked' ? 'Linked' : live?.mode.fieldMode === 'allInOne' ? 'All-in-one' : '';
  const segments = inShell ? [page.label, desk?.event?.shortName || desk?.event?.name || '', modeWord] : [desk?.library?.home ? 'Events' : desk?.wizard.needed ? 'Setup' : ''];

  // Stop All is on every screen. With no state yet (connecting, or the core unreachable) the event bar cannot draw, so this bar carries Stop All and Emergency alone.
  const standbyStopAll = (
    <div className="connbar" aria-label="Event bar">
      <div className="connbar-fit" />
      <div className="connbar-group connbar-stop-slot" data-slot="stop-all">
        <button type="button" className="btn connbar-emergency" aria-haspopup="dialog" onClick={() => setEmergencyOpen('raise')}>
          <Icon name="about" size={18} /> Emergency
        </button>
        <button type="button" className="btn stop connbar-stop-all" onClick={() => pressStopAll()}>
          <Icon name="stop" size={18} /> Stop All
        </button>
      </div>
    </div>
  );

  const eventBar =
    state && desk ? <EventBar state={state} desk={desk} now={now} theme={theme} onTheme={() => setMode(theme === 'dark' ? 'light' : 'dark')} onEmergency={() => setEmergencyOpen('raise')} /> : null;

  const silent = status.kind === 'up' && status.waitingSince !== undefined ? <NotAnswering since={status.waitingSince} timeZone={desk?.event?.timeZone} /> : null;

  const unreachable = message('ui.coreUnreachable');
  let body;
  if (!state || !desk) {
    body = lost ? null : (
      <>
        {standbyStopAll}
        <BannerWaiting />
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
        <BannerWaiting />
        <EmergencyStrip state={state} onClear={() => setEmergencyOpen('clear')} />
        {silent}
        <CallStrip state={state} />
        <div className="page-wrap">
          <main className="page page-anim" tabIndex={-1} aria-label="Events">
            <Fault fallback={(again) => <PageFault again={again} />}>
              <MainOnly>
                <EventsHome onRequest={setEventRequest} />
              </MainOnly>
            </Fault>
          </main>
        </div>
      </>
    );
  } else if (desk.wizard.needed) {
    body = (
      <>
        {eventBar}
        <BannerWaiting />
        <div className="page-wrap">
          <main className="page page-anim" tabIndex={-1} aria-label="Set up OpenArena">
            <Fault fallback={(again) => <PageFault again={again} />}>
              <MainOnly>
                <Wizard />
              </MainOnly>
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
          <BannerWaiting />
          <EmergencyStrip state={state} onClear={() => setEmergencyOpen('clear')} />
          {silent}
          <CallStrip state={state} />
          <ClockBackNotice state={state} now={status.kind === 'up' ? status.coreNow : undefined} />
          {desk.lan.restartNeeded ? (
            <div className="desk-status-card" role="status">
              <span className="badge info">Restart</span>
              <span>{restartNoticeText(desk.lan.restartReasons)}</span>
              <MainOnly>
                <button type="button" className="btn small" aria-disabled={matchRunning || undefined} title={matchRunning ? 'Restart after this match ends.' : undefined} onClick={() => void restartCore()}>
                  Restart OpenArena now
                </button>
              </MainOnly>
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
          {lost ? null : (
            <>
              <ToastHost />
              {/* The strip runs only the screens of the crowd, so an error in it takes nothing else away. Another page tries it again. */}
              <Fault key={page.id} fallback={() => null}>
                <AutoStrip page={page.id} onScreens={() => go('crowd')} onDelay={() => setCardOpen(true)} />
              </Fault>
              <StatusBar status={status} desk={desk} />
            </>
          )}
        </div>
      </div>
    );
  }
  body = (
    <>
      {lost ? (
        <>
          {shut && !shut.mayStop ? null : standbyStopAll}
          <BannerWaiting />
          {shut ? (
            <SecondDoor why={shut.why} mayStop={shut.mayStop} kept={Boolean(state && desk)} />
          ) : (
            <div className="standby" role="alert">
              <h1>{unreachable.what}</h1>
              <p>If a robot must stop, stop it by hand now.</p>
              <p>{unreachable.todo}</p>
            </div>
          )}
        </>
      ) : null}
      {/* A core that started again may have another event, so its pages start new. */}
      <div key={desk ? `${desk.dataDir}|${desk.health.startedAt}` : ''} className="link-part" hidden={lost}>
        {body}
      </div>
    </>
  );

  // It stays while the core is silent: a banner is sent until the core has it. Only the door of a second desk can shut it.
  const emergencyDialog = (
    <div className="link-door">
      {emergencyOpen && (!shut || (emergencyOpen === 'raise' && shut.mayStop)) ? <EmergencyDialog mode={emergencyOpen} state={state} onClose={() => setEmergencyOpen(null)} {...(live ? { onClear: () => setEmergencyOpen('clear') } : {})} /> : null}
    </div>
  );

  return (
    <div className="shell">
      <SimulationBand on={desk?.simulation === true} />
      <TitleBar menus={menus} segments={segments} onSettings={() => go('settings')} settingsCurrent={inShell && page.id === 'settings'} modal={emergencyOpen !== null || cardOpen || eventRequest !== null || signInAsked} />
      <StopWaiting />
      {ctx ? (
        <DeskContext.Provider value={ctx}>
          {body}
          <OwnFault
            onClose={() => {
              setCardOpen(false);
              closeEventFlow();
            }}
          >
            {cardOpen ? <StatusCardDialog onClose={() => setCardOpen(false)} /> : null}
            {eventRequest && live && desk ? <EventFlow request={eventRequest} state={live} desk={desk} onClose={closeEventFlow} /> : null}
            <LogLossAsk />
            <SignInAsk />
          </OwnFault>
          {inShell && live ? <FieldKeys state={live} /> : null}
        </DeskContext.Provider>
      ) : (
        body
      )}
      {/* On its own: another dialog that fails must not take Emergency away, and the first answer of the core never empties it. */}
      <DeskContext.Provider value={ctx}>
        <OwnFault onClose={() => setEmergencyOpen(null)}>{emergencyDialog}</OwnFault>
      </DeskContext.Provider>
      {inShell ? null : (
        <>
          <ToastHost />
          <StatusBar status={status} desk={desk} />
        </>
      )}
    </div>
  );
}
