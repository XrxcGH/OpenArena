/**
 * The title bar's row of menu buttons (role="menubar"). One button is in the
 * Tab order; Left and Right (Home and End) move between menus, also while one
 * is open; Down, Enter, and Space open one; Escape closes it. The owner can
 * open a menu by id (Alt+letter, F10) with `openId`.
 * Ported from Kinetic (Apache-2.0, Copyright 2026 Eric Dean). Values follow the Groundwork product UI guide.
 */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { PopupMenu, type MenuEntry } from './Menu.js';

export interface MenuDef {
  id: string;
  label: string;
  /** Built when the menu opens, so checks and disabled states are current. */
  items(): MenuEntry[];
}

export function MenuBar({
  menus,
  label = 'Application menu',
  labelFor,
  keyShortcutFor,
  openId,
  onOpenChange,
  inert = false,
  minWidth = 260,
}: {
  menus: MenuDef[];
  label?: string;
  labelFor?(id: string): ReactNode;
  keyShortcutFor?(id: string): string | undefined;
  openId?: string | null;
  onOpenChange?(id: string | null): void;
  inert?: boolean;
  minWidth?: number;
}) {
  const [open, setOpen] = useState<{ id: string; x: number; y: number; items: MenuEntry[] } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttons = useRef<Record<string, HTMLButtonElement | null>>({});
  const justClosed = useRef<{ id: string; at: number } | null>(null);
  const openRef = useRef(open);
  openRef.current = open;

  const show = (id: string) => {
    const def = menus.find((m) => m.id === id);
    const el = buttons.current[id];
    if (!def || !el) return;
    const r = el.getBoundingClientRect();
    setOpen({ id, x: r.left, y: r.bottom + 6, items: def.items() });
  };
  const close = (refocus: boolean) => {
    const cur = openRef.current;
    if (!cur) return;
    justClosed.current = { id: cur.id, at: performance.now() };
    setOpen(null);
    if (refocus) buttons.current[cur.id]?.focus();
  };

  const [active, setActive] = useState(menus[0]?.id ?? '');
  const tabStop = menus.some((m) => m.id === active) ? active : menus[0]?.id;
  const focusMenu = (id: string, openIt: boolean) => {
    setActive(id);
    buttons.current[id]?.focus();
    if (openIt) show(id);
  };
  const step = (from: string, dir: number | 'first' | 'last', openIt: boolean) => {
    const i = menus.findIndex((m) => m.id === from);
    const next = dir === 'first' ? menus[0] : dir === 'last' ? menus[menus.length - 1] : menus[(i + dir + menus.length) % menus.length];
    if (next) focusMenu(next.id, openIt);
  };

  const shownId = open?.id ?? null;
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  useEffect(() => {
    onOpenChangeRef.current?.(shownId);
  }, [shownId]);

  useEffect(() => {
    if (openId === undefined) return;
    const cur = openRef.current;
    if (openId === null) {
      if (cur) close(false);
    } else if (cur?.id !== openId && menus.some((m) => m.id === openId)) {
      focusMenu(openId, true);
    }
  }, [openId]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    if (inert) {
      el.setAttribute('inert', '');
      if (openRef.current) close(false);
    } else el.removeAttribute('inert');
  }, [inert]);

  return (
    <div
      ref={rootRef}
      className="tb-menubar"
      role="menubar"
      aria-label={label}
      onKeyDown={(e) => {
        if (!open || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
        e.preventDefault();
        e.stopPropagation();
        step(open.id, e.key === 'ArrowRight' ? 1 : -1, true);
      }}
    >
      {menus.map((m) => (
        <button
          key={m.id}
          ref={(el) => {
            buttons.current[m.id] = el;
          }}
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={open?.id === m.id}
          aria-keyshortcuts={keyShortcutFor?.(m.id)}
          aria-label={labelFor ? m.label : undefined}
          tabIndex={m.id === tabStop ? 0 : -1}
          onFocus={() => setActive(m.id)}
          className={`tb-menu-btn${open?.id === m.id ? ' open' : ''}`}
          onClick={() => {
            const jc = justClosed.current;
            if (jc && jc.id === m.id && performance.now() - jc.at < 300) return;
            show(m.id);
          }}
          onMouseEnter={() => {
            if (open && open.id !== m.id) show(m.id);
          }}
          onKeyDown={(e) => {
            if (open) return;
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              show(m.id);
            } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
              e.preventDefault();
              e.stopPropagation();
              step(m.id, e.key === 'ArrowRight' ? 1 : -1, false);
            } else if (e.key === 'Home' || e.key === 'End') {
              e.preventDefault();
              step(m.id, e.key === 'Home' ? 'first' : 'last', false);
            }
          }}
        >
          {labelFor ? labelFor(m.id) : m.label}
        </button>
      ))}
      {open ? <PopupMenu key={open.id} x={open.x} y={open.y} items={open.items} label={menus.find((m) => m.id === open.id)?.label} minWidth={minWidth} onClose={() => close(true)} /> : null}
    </div>
  );
}
