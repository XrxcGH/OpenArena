import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CUSTOM_EMERGENCY_MAX, CUSTOM_EMERGENCY_START, EMERGENCY_DEFAULT_TEXT, EMERGENCY_LABELS, GROUNDWORK_URL, PRODUCT_NAME, STATUS_CARD_LABELS, message, robotsMayRun, says, type DeskInfo, type EmergencyKind, type OpenArenaState, type ScreenSeen, type StatusCardKind } from '@openarena/domain';
import { fetchState, type CoreStatus } from './api.js';
import { DeskContext, fetchDesk, post, useDesk, type DeskContextValue } from './desk.js';
import { signInAskStore } from './lib/signInAsk.js';
import { useStore } from './lib/store.js';
import { setUiScale, stepUiScale, UI_SCALES, useUiScale } from './lib/uiScale.js';
import { HOME_PAGE, PAGES, PAGE_SECTIONS } from './pages/index.js';
import { SignInAsk } from './shell/AdminGate.js';
import { setColors, setMode, syncDesktopAppearance, useAppearance, type Colors } from './shell/appearance.js';
import { EventBar, type Theme } from './shell/EventBar.js';
import { Icon } from './shell/icons.js';
import type { MenuEntry } from './shell/Menu.js';
import { Modal, Problems } from './shell/Modal.js';
import { setNavCollapsed, useNarrowWindow, useNavCollapsed } from './shell/navCollapse.js';
import { restartNoticeText, restartWaits } from './shell/status.js';
import { StatusBar } from './shell/StatusBar.js';
import { TitleBar, type TitleMenu } from './shell/TitleBar.js';
import { ERROR_MS, notify, ToastHost } from './shell/toast.js';
import { Wizard } from './wizard/Wizard.js';
import { printPage } from './lib/printTab.js';
import { EventsHome } from './events/EventsHome.js';
import { EventFlow, type EventRequest } from './events/EventDialogs.js';
import { restartFromBrowser } from './events/eventsApi.js';
import { eventMenuItems } from './events/menu.js';
import { stopAll } from './pages/robotApi.js';
import { requestPractice } from './lib/practice.js';
import { FieldKeys, KEYS_HELP_EVENT } from './shell/FieldKeys.js';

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
  const [now, setNow] = useState(() => new Date());
  const scale = useUiScale();
  const collapsedPref = useNavCollapsed();
  const narrow = useNarrowWindow();
  const signInAsked = useStore(signInAskStore) !== null;
  const [narrowOpen, setNarrowOpen] = useState(false);
  const collapsed = narrow ? !narrowOpen : collapsedPref;
  const overlay = narrow && narrowOpen;
  const navRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [navMore, setNavMore] = useState(false);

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

  const toast = useCallback((text: string, kind: 'ok' | 'err' | 'info' | 'warn' = 'ok') => {
    notify(text, kind);
  }, []);

  // A match clock is running. A restart now would take the core away, and Stop All with it, until the core is back.
  const live = status.kind === 'up' ? status.state : null;
  const matchRunning = live ? Object.values(live.matches.onField).some((k) => k != null && robotsMayRun(live.matches.byKey[k]?.state ?? 'scheduled')) : false;

  const restartCore = useCallback(async () => {
    if (matchRunning) {
      toast('Restart the core after this match ends. Stop All stays on the event bar.', 'warn');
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
      toast('Restarting the OpenArena core. Screens keep their last picture.', 'info');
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

  const switchTheme = useCallback((next: Theme) => setMode(next), []);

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
  useEffect(() => {
    document.title = inShell ? `${page.label} · ${PRODUCT_NAME}` : PRODUCT_NAME;
  }, [inShell, page.label]);

  // The open page's item scrolls into view; the foot fades the items above it while more are below.
  useEffect(() => {
    navRef.current?.querySelector('.nav-item.active')?.scrollIntoView({ block: 'nearest' });
  }, [page.id]);
  useEffect(() => {
    const el = navRef.current;
    if (!el) return;
    const update = () => setNavMore(el.scrollTop + el.clientHeight < el.scrollHeight - 1);
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    ro?.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      ro?.disconnect();
    };
  }, [inShell]);

  const menus = buildMenus({
    inShell,
    theme,
    colors,
    collapsed: collapsedPref,
    scale,
    emergencyUp: Boolean(state?.alerts.emergency),
    matchRunning,
    go,
    setTheme: switchTheme,
    restartCore,
    openEmergency: (mode) => setEmergencyOpen(mode),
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
        <button type="button" className="btn stop connbar-stop-all" onClick={() => void stopAll().then((r) => (r.refused.length > 0 ? r.refused.forEach((why) => notify(why, 'err')) : notify(r.says, 'info')))}>
          <span aria-hidden="true">✕</span> Stop All
        </button>
      </div>
    </div>
  );

  let body;
  if (status.kind === 'down') {
    const m = message('ui.coreUnreachable');
    body = (
      <>
        {standbyStopAll}
        <div className="standby" role="alert">
          <h1>{m.what}</h1>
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
        <EventBar state={state} desk={desk} now={now} theme={theme} onTheme={() => switchTheme(theme === 'dark' ? 'light' : 'dark')} onEmergency={() => setEmergencyOpen(state.alerts.emergency ? 'clear' : 'raise')} />
        <EmergencyStrip state={state} onClear={() => setEmergencyOpen('clear')} />
        <div className="page-wrap">
          <main className="page page-anim" tabIndex={-1} aria-label="Events">
            <EventsHome onRequest={setEventRequest} />
          </main>
        </div>
      </>
    );
  } else if (desk.wizard.needed) {
    body = (
      <>
        <EventBar state={state} desk={desk} now={now} theme={theme} onTheme={() => switchTheme(theme === 'dark' ? 'light' : 'dark')} onEmergency={() => setEmergencyOpen(state.alerts.emergency ? 'clear' : 'raise')} />
        <div className="page-wrap">
          <main className="page page-anim" tabIndex={-1} aria-label="Set up OpenArena">
            <Wizard />
          </main>
        </div>
      </>
    );
  } else {
    const Page = page.component;
    body = (
      <div className={`app app-body${collapsed ? ' nav-collapsed' : ''}${overlay ? ' nav-overlay' : ''}`}>
        <nav
          ref={navRef}
          className="nav"
          aria-label="Pages"
          onKeyDown={(e) => {
            if (overlay && e.key === 'Escape') {
              setNarrowOpen(false);
              toggleRef.current?.focus();
            }
          }}
          onBlur={(e) => {
            const to = e.relatedTarget as Node | null;
            if (overlay && to && !e.currentTarget.contains(to)) setNarrowOpen(false);
          }}
        >
          {PAGE_SECTIONS.map((section) => (
            <div className="nav-section" key={section} role="group" aria-label={section}>
              <div className="nav-section-title" aria-hidden="true">
                {section}
              </div>
              {PAGES.filter((p) => (p.section ?? PAGE_SECTIONS[0]) === section && (!p.shown || !desk || !state || p.shown(desk, state))).map((p) => (
                <button key={p.id} type="button" className={`nav-item${p.id === page.id ? ' active' : ''}`} aria-current={p.id === page.id ? 'page' : undefined} title={collapsed ? p.label : undefined} onClick={() => go(p.id)}>
                  <span className="nav-icon" aria-hidden="true">
                    <Icon name={p.icon ?? p.id} />
                  </span>
                  <span className="nav-label truncate">{p.label}</span>
                </button>
              ))}
            </div>
          ))}
          <div className={`nav-foot${navMore ? ' has-more' : ''}`}>
            <button
              ref={toggleRef}
              type="button"
              className="nav-collapse-btn"
              onClick={() => (narrow ? setNarrowOpen((v) => !v) : setNavCollapsed(!collapsedPref))}
              title={collapsed ? 'Expand the side menu' : 'Collapse the side menu'}
              aria-label={collapsed ? 'Expand the side menu' : 'Collapse the side menu'}
              aria-expanded={!collapsed}
            >
              <span className="nav-collapse-icon" aria-hidden="true">
                {collapsed ? '»' : '«'}
              </span>
              <span className="nav-collapse-text" aria-hidden="true">
                Collapse
              </span>
            </button>
          </div>
        </nav>
        {overlay ? <div className="nav-scrim fade-in" onClick={() => setNarrowOpen(false)} aria-hidden="true" /> : null}
        <div className="main">
          <EventBar state={state} desk={desk} now={now} theme={theme} onTheme={() => switchTheme(theme === 'dark' ? 'light' : 'dark')} onEmergency={() => setEmergencyOpen(state.alerts.emergency ? 'clear' : 'raise')} />
          <EmergencyStrip state={state} onClear={() => setEmergencyOpen('clear')} />
          {desk.lan.restartNeeded ? (
            <div className="desk-status-card" role="status">
              <span className="badge info">Restart</span>
              <span>{restartNoticeText(desk.lan.restartReasons)}</span>
              <button type="button" className="btn small" aria-disabled={matchRunning || undefined} title={matchRunning ? 'Restart after this match ends.' : undefined} onClick={() => void restartCore()}>
                Restart the core now
              </button>
            </div>
          ) : null}
          <div className="page-wrap">
            <main className="page page-anim" key={page.id} tabIndex={-1} aria-label={page.label}>
              <Page state={state} />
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
      {ctx ? (
        <DeskContext.Provider value={ctx}>
          {body}
          {emergencyOpen && state ? <EmergencyDialog mode={emergencyOpen} state={state} onClose={() => setEmergencyOpen(null)} /> : null}
          {cardOpen ? <StatusCardDialog onClose={() => setCardOpen(false)} /> : null}
          {eventRequest && state && desk ? <EventFlow request={eventRequest} state={state} desk={desk} onClose={closeEventFlow} /> : null}
          {inShell && state ? <FieldKeys state={state} /> : null}
          <SignInAsk />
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

/** The title bar's menus: File, Edit, View, Event, and Help. Items are built when a menu opens. */
export function buildMenus(c: {
  inShell: boolean;
  theme: Theme;
  colors: Colors;
  collapsed: boolean;
  scale: number;
  emergencyUp: boolean;
  matchRunning: boolean;
  go: (id: string) => void;
  setTheme: (t: Theme) => void;
  restartCore: () => Promise<void>;
  openEmergency: (mode: 'raise' | 'clear') => void;
  openStatusCard: () => void;
  /** New event, Open event, Close event, and Recent events (events/menu.ts). */
  eventItems: MenuEntry[];
}): TitleMenu[] {
  const bridge = typeof window === 'undefined' ? undefined : window.openarena?.desktop;
  const page = (label: string, id: string): MenuEntry => ({ label, onSelect: () => c.go(id), disabled: !c.inShell });
  return [
    {
      id: 'file',
      label: 'File',
      access: 0,
      items: () => [
        ...c.eventItems,
        page('Make a backup', 'reports'),
        page('Export teams', 'teams'),
        { kind: 'sep' },
        { label: 'Restart the core', onSelect: () => void c.restartCore(), disabled: c.matchRunning, ...(c.matchRunning ? { desc: 'After this match ends' } : {}) },
        ...(bridge ? [{ kind: 'sep' as const }, { label: 'Stop OpenArena', onSelect: () => void bridge.stop() }] : []),
      ],
    },
    {
      id: 'edit',
      label: 'Edit',
      access: 0,
      items: () => {
        // Read the field that had the focus before the menu took it.
        const el = document.activeElement;
        const editable = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? (!el.disabled && !el.readOnly ? el : null) : null;
        const run = (cmd: string) => () => {
          editable?.focus();
          document.execCommand(cmd);
        };
        const text = (label: string, cmd: string, shortcut: string): MenuEntry => ({ label, onSelect: run(cmd), disabled: !editable, shortcut });
        return [
          ...(editable ? [] : [{ kind: 'title' as const, label: 'Click in a text field to edit its text' }]),
          text('Undo', 'undo', 'Ctrl+Z'),
          text('Redo', 'redo', 'Ctrl+Y'),
          { kind: 'sep' },
          text('Cut', 'cut', 'Ctrl+X'),
          text('Copy', 'copy', 'Ctrl+C'),
          text('Paste', 'paste', 'Ctrl+V'),
          text('Select all', 'selectAll', 'Ctrl+A'),
        ];
      },
    },
    {
      id: 'view',
      label: 'View',
      access: 0,
      items: () => [
        { label: 'Dark mode', checked: c.theme === 'dark', onSelect: () => c.setTheme('dark') },
        { label: 'Light mode', checked: c.theme === 'light', onSelect: () => c.setTheme('light') },
        { kind: 'sep' },
        { label: 'Iris theme', checked: c.colors === 'iris', onSelect: () => setColors('iris') },
        { label: 'Graphite theme', checked: c.colors === 'graphite', onSelect: () => setColors('graphite') },
        { kind: 'sep' },
        { label: 'Collapse the side menu', checked: c.collapsed, onSelect: () => setNavCollapsed(!c.collapsed) },
        { kind: 'sep' },
        { label: 'Zoom in', shortcut: 'Ctrl+=', disabled: c.scale >= UI_SCALES[4], onSelect: () => setUiScale(stepUiScale(c.scale, 1)) },
        { label: 'Zoom out', shortcut: 'Ctrl+-', disabled: c.scale <= UI_SCALES[0], onSelect: () => setUiScale(stepUiScale(c.scale, -1)) },
        { label: `Actual size (now ${Math.round(c.scale * 100)}%)`, shortcut: 'Ctrl+0', disabled: c.scale === 1, onSelect: () => setUiScale(1) },
      ],
    },
    {
      id: 'event',
      label: 'Event',
      access: 3,
      items: () => [
        page('Event', 'event'),
        page('Teams', 'teams'),
        page('Schedule', 'schedule'),
        page('Matches', 'matches'),
        { label: 'Start a practice match', shortcut: 'Ctrl+Shift+P', onSelect: () => { c.go('matches'); requestPractice(); }, disabled: !c.inShell },
        page('Results and rankings', 'results'),
        { kind: 'sep' },
        c.emergencyUp
          ? { label: 'Clear the emergency banner', onSelect: () => c.openEmergency('clear'), disabled: !c.inShell }
          : { label: 'Raise the emergency banner', onSelect: () => c.openEmergency('raise'), disabled: !c.inShell },
        { label: 'Show a status card', onSelect: () => c.openStatusCard(), disabled: !c.inShell },
      ],
    },
    {
      id: 'help',
      label: 'Help',
      access: 0,
      items: () => [
        { label: 'Keys and buttons', shortcut: '?', onSelect: () => window.dispatchEvent(new Event(KEYS_HELP_EVENT)), disabled: !c.inShell },
        page(`About ${PRODUCT_NAME}`, 'about'),
        { label: 'Groundwork Robotics website', desc: 'Opens in your browser', onSelect: () => void window.open(GROUNDWORK_URL, '_blank', 'noopener') },
      ],
    },
  ];
}

const PUBLIC_SCREENS: ReadonlyArray<ScreenSeen['kind']> = ['display', 'pit', 'timer'];
const TABLETS: ReadonlyArray<ScreenSeen['kind']> = ['score', 'ref'];

/** Where an emergency banner shows. The front page and the test card do not show it, and a crew tablet warns no crowd. */
export function bannerReach(screens: ReadonlyArray<Pick<ScreenSeen, 'kind'>> | undefined): { says: string; seen: boolean } {
  if (!screens) return { says: 'Sent to the connected screens.', seen: true };
  const count = (kinds: ReadonlyArray<ScreenSeen['kind']>, one: string) => {
    const n = screens.filter((s) => kinds.includes(s.kind)).length;
    return n === 0 ? '' : `${n} ${one}${n === 1 ? '' : 's'}`;
  };
  const inPublic = count(PUBLIC_SCREENS, 'public screen');
  const sent = [inPublic, count(TABLETS, 'tablet')].filter(Boolean).join(' and ');
  return { says: [inPublic ? '' : 'No public screen is connected. Tell people yourself.', sent && `Sent to ${sent}.`].filter(Boolean).join(' '), seen: inPublic !== '' };
}

export function EmergencyStrip({ state, onClear }: { state: OpenArenaState; onClear: () => void }) {
  const e = state.alerts.emergency;
  const card = state.alerts.statusCard;
  const { desk, toast } = useDesk();
  const clearCard = async () => {
    const r = await post('/api/status-card', { kind: 'cleared' });
    toast(r.ok ? says('card.cleared') : r.says, r.ok ? 'ok' : 'err');
  };
  return (
    <>
      {e ? (
        <div className="desk-emergency" role="alert">
          <span className="kind">{EMERGENCY_LABELS[e.kind]}</span>
          <span>{e.message}</span>
          <span style={{ opacity: 0.8 }}>{bannerReach(desk.screens).says} Up since {new Date(e.raisedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
          <button type="button" className="btn" onClick={onClear}>
            Clear banner
          </button>
        </div>
      ) : null}
      {desk.health?.unsaved ? (
        <div className="desk-status-card" role="alert">
          <span className="badge err">Not saved</span>
          <span>{says(desk.health.unsavedKept === false ? 'log.restartLoses' : 'log.safetyNotSaved')}</span>
        </div>
      ) : null}
      {card ? (
        <div className="desk-status-card" role="status">
          <span className="badge info">Status card</span>
          <span>
            {[STATUS_CARD_LABELS[card.kind], card.message, card.returnAt ? `Back at ${new Date(card.returnAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''].filter(Boolean).map((part, i, all) => (i < all.length - 1 && !/[.!?]$/.test(part) ? `${part}.` : part)).join(' ')}
          </span>
          <button type="button" className="btn small" onClick={() => void clearCard()}>
            Clear card
          </button>
        </div>
      ) : null}
    </>
  );
}

const EMERGENCY_KINDS: EmergencyKind[] = ['evacuate', 'shelter', 'medical', 'hold', 'custom'];

function EmergencyDialog({ mode, state, onClose }: { mode: 'raise' | 'clear'; state: OpenArenaState; onClose: () => void }) {
  const { desk, toast } = useDesk();
  const [kind, setKind] = useState<EmergencyKind>('hold');
  const [text, setText] = useState<string>(EMERGENCY_DEFAULT_TEXT.hold);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const submit = async () => {
    setBusy(true);
    const r = mode === 'raise' ? await post('/api/emergency/raise', { kind, message: text, confirm: true }) : await post('/api/emergency/clear', { confirm: true });
    setBusy(false);
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    if (r.saved === false) toast(String(r.says), 'warn');
    if (r.stillRunning) toast(String(r.stillRunning), 'warn');
    else if (r.saved !== false) {
      const reach = bannerReach(desk.screens);
      toast(mode === 'raise' ? `The emergency banner is up. ${reach.says}` : 'The emergency banner is cleared.', mode === 'raise' && !reach.seen ? 'warn' : 'ok');
    }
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
          <button type="button" className="btn warn" onClick={() => void submit()} disabled={busy}>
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
            <input type="radio" name="emergency-kind" checked={kind === k} onChange={() => { setKind(k); setText(k === 'custom' ? CUSTOM_EMERGENCY_START : EMERGENCY_DEFAULT_TEXT[k]); }} />
            <span>
              <strong>{EMERGENCY_LABELS[k]}</strong>
              <span className="why">{k === 'custom' ? `One line you type, at most ${CUSTOM_EMERGENCY_MAX} characters.` : EMERGENCY_DEFAULT_TEXT[k]}</span>
            </span>
          </label>
        ))}
      </div>
      <div className="field-row" style={{ marginTop: 12 }}>
        <label htmlFor="emergency-text">Text on the screens</label>
        {/* A new kind brings a new box. The custom one opens with its text selected, so typing replaces it. */}
        <input key={kind} id="emergency-text" className="input" maxLength={CUSTOM_EMERGENCY_MAX} value={text} autoFocus={kind === 'custom'} onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} />
      </div>
    </Modal>
  );
}

/** What the status card dialog sends: the return time is a clock time later today on this computer. */
export function statusCardRequest(kind: StatusCardKind, text: string, time: string, now: Date): { body: { kind: StatusCardKind; message: string; returnAt: string | null } } | { problem: string } {
  let returnAt: string | null = null;
  if (time) {
    const [h, m] = time.split(':').map(Number);
    const at = new Date(now);
    at.setHours(h!, m!, 0, 0);
    if (at.getTime() <= now.getTime()) return { problem: says('card.returnPassed') };
    returnAt = at.toISOString();
  }
  return { body: { kind, message: text.trim(), returnAt } };
}

/** Lunch, a break, a delay, a field reset, or one line of the host's own, with an optional return time. */
export function StatusCardDialog({ onClose }: { onClose: () => void }) {
  const { toast } = useDesk();
  const [kind, setKind] = useState<StatusCardKind>('lunch');
  const [text, setText] = useState('');
  const [time, setTime] = useState('');
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const submit = async () => {
    const q = statusCardRequest(kind, text, time, new Date());
    if ('problem' in q) return setProblems([q.problem]);
    setBusy(true);
    const r = await post('/api/status-card', q.body);
    setBusy(false);
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    toast(says('card.up'), 'ok');
    onClose();
  };
  return (
    <Modal
      title="Show a status card"
      onClose={onClose}
      busy={busy}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn primary" onClick={() => void submit()} disabled={busy}>
            Show card
          </button>
        </>
      }
    >
      <Problems items={problems} />
      <div className="field-row">
        <label htmlFor="card-kind">Kind</label>
        <select id="card-kind" className="select" value={kind} onChange={(e) => setKind(e.target.value as StatusCardKind)}>
          {(Object.keys(STATUS_CARD_LABELS) as StatusCardKind[]).map((k) => (
            <option key={k} value={k}>
              {STATUS_CARD_LABELS[k]}
            </option>
          ))}
        </select>
      </div>
      <div className="field-row">
        <label htmlFor="card-text">{kind === 'custom' ? 'Text on screens (one line)' : 'Text on screens (one line, optional)'}</label>
        <input id="card-text" className="input" maxLength={80} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      <div className="field-row">
        <label htmlFor="card-time">Back at (optional)</label>
        <input id="card-time" className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
      </div>
    </Modal>
  );
}
