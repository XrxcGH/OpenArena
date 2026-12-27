import { GROUNDWORK_URL, MAIN_ONLY_SAYS, PRODUCT_NAME } from '@openarena/domain';
import { KEYS_HELP_EVENT } from './FieldKeys.js';
import { requestPractice } from '../lib/practice.js';
import { setUiScale, stepUiScale, UI_SCALES } from '../lib/uiScale.js';
import { setColors, type Colors } from './appearance.js';
import type { Theme } from './EventBar.js';
import type { MenuEntry } from './Menu.js';
import { setNavCollapsed } from './navCollapse.js';
import type { TitleMenu } from './TitleBar.js';

type Editable = HTMLInputElement | HTMLTextAreaElement;
const editableOf = (el: unknown): Editable | null => ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && !el.disabled && !el.readOnly ? el : null);

/** The text field the person was in. A press on a menu takes the focus before the menu is built, so it is kept here. */
let lastField: Editable | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener?.('focusin', (e) => {
    if (!(e.target as Element).closest?.('.tb-menubar, .menu')) lastField = editableOf(e.target);
  });
  // A press beside every field leaves it too. Another window in front does not.
  document.addEventListener?.('focusout', (e) => {
    if (!e.relatedTarget && document.hasFocus()) lastField = null;
  });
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
  /** The desk of a second computer. */
  second?: boolean;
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
        page('Back up now…', 'reports'),
        page('Export teams (CSV)…', 'teams'),
        { kind: 'sep' },
        { label: 'Restart OpenArena', onSelect: () => void c.restartCore(), disabled: c.matchRunning || c.second, ...(c.second ? { desc: MAIN_ONLY_SAYS } : c.matchRunning ? { desc: 'After this match ends' } : {}) },
        ...(bridge ? [{ kind: 'sep' as const }, { label: 'Stop OpenArena', onSelect: () => void bridge.stop() }] : []),
      ],
    },
    {
      id: 'edit',
      label: 'Edit',
      access: 0,
      items: () => {
        const editable = editableOf(document.activeElement) ?? (lastField?.isConnected ? editableOf(lastField) : null);
        const run = (cmd: string) => () => {
          editable?.focus();
          document.execCommand(cmd);
        };
        const text = (label: string, cmd: string, shortcut: string): MenuEntry => ({ label, onSelect: run(cmd), disabled: !editable, shortcut });
        return [
          ...(editable ? [] : [{ kind: 'note' as const, label: 'Click in a text field first.' }]),
          text('Undo', 'undo', 'Ctrl+Z'),
          text('Redo', 'redo', 'Ctrl+Y'),
          { kind: 'sep' },
          text('Cut', 'cut', 'Ctrl+X'),
          text('Copy', 'copy', 'Ctrl+C'),
          // A page cannot paste by itself. The desktop app does it; in a browser only the keys work.
          { ...text('Paste', 'paste', 'Ctrl+V'), ...(bridge?.paste ? { onSelect: () => (editable?.focus(), void bridge.paste!()) } : { disabled: true, ...(editable ? { desc: 'Press Ctrl+V in this browser' } : {}) }) },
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
        page('Day plan', 'day'),
        page('Schedule', 'schedule'),
        page('Matches', 'matches'),
        { label: 'Start a practice match', shortcut: 'Ctrl+Shift+P', onSelect: () => { c.go('matches'); requestPractice(); }, disabled: !c.inShell },
        page('Results and rankings', 'results'),
        { kind: 'sep' },
        c.emergencyUp
          ? { label: 'Clear the emergency banner', onSelect: () => c.openEmergency('clear'), disabled: !c.inShell }
          : { label: 'Emergency…', onSelect: () => c.openEmergency('raise'), disabled: !c.inShell },
        { label: 'Show a status card…', onSelect: () => c.openStatusCard(), disabled: !c.inShell },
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
