import { says, type EventLibraryInfo } from '@openarena/domain';
import { dateRange } from '../lib/labels.js';
import type { MenuEntry } from '../shell/Menu.js';
import type { EventRequest } from './EventDialogs.js';

/**
 * The File menu's event items: New event, Open event (Ctrl+O), Close event, and Recent events. A pinned run
 * shows the three items disabled with the reason. An older core with no library gets none.
 */
export function eventMenuItems(lib: EventLibraryInfo | null | undefined, open: (r: EventRequest) => void): MenuEntry[] {
  if (!lib) return [];
  if (!lib.enabled) {
    const why = lib.pinnedSays ?? undefined;
    const off = (label: string, shortcut?: string): MenuEntry => ({ label, disabled: true, onSelect: () => undefined, ...(why ? { desc: why } : {}), ...(shortcut ? { shortcut } : {}) });
    return [off('New event'), off('Open event', 'Ctrl+O'), off('Close event'), { kind: 'sep' }];
  }
  const recent: MenuEntry[] =
    lib.recent.length > 0
      ? [
          { kind: 'title', label: 'Recent events' },
          ...lib.recent.map((r): MenuEntry => {
            const current = r.id === lib.currentId;
            const desc = [r.eventKey, dateRange(r.startDate, r.endDate), r.movedAside ? says('events.movedAside') : ''].filter(Boolean).join(', ');
            return { label: r.name || 'Not named yet', checked: current, disabled: current, onSelect: () => open({ kind: 'open', id: r.id }), ...(desc ? { desc } : {}) };
          }),
        ]
      : [];
  return [
    { label: 'New event', onSelect: () => open({ kind: 'new' }) },
    { label: 'Open event', shortcut: 'Ctrl+O', onSelect: () => open({ kind: 'open' }) },
    { label: 'Close event', disabled: lib.home, onSelect: () => open({ kind: 'close' }) },
    ...recent,
    { kind: 'sep' },
  ];
}
