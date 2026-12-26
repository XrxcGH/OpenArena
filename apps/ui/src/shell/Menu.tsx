/**
 * Popup menu (title bar menus, dropdowns). Arrows move, Enter and Space
 * activate, Escape closes, a letter jumps to the next item that starts with it.
 * x and y are viewport coordinates; the menu converts them for the UI scale.
 * Ported from Kinetic (Apache-2.0, Copyright 2026 Eric Dean). Values follow the Groundwork brand.
 */

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { captureReturnFocus, focusIsLost, menuOpeners, restoreFocus } from '../lib/focus.js';
import { cssZoomFactor } from '../lib/uiScale.js';
import { Icon } from './icons.js';

export type MenuEntry =
  | {
      kind?: 'item';
      label: string;
      onSelect(): void;
      disabled?: boolean;
      danger?: boolean;
      /** A menuitemcheckbox; the check shows in the icon slot. */
      checked?: boolean;
      shortcut?: string;
      desc?: ReactNode;
    }
  | { kind: 'sep' }
  | { kind: 'title'; label: string }
  /** A sentence, not a heading. */
  | { kind: 'note'; label: string };

const isSelectable = (i: MenuEntry) => (i.kind ?? 'item') === 'item' && !(i as { disabled?: boolean }).disabled;

export function PopupMenu({ x, y, items, onClose, label, minWidth }: { x: number; y: number; items: MenuEntry[]; onClose(): void; label?: string; minWidth?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [opener] = useState(captureReturnFocus);
  const [pos, setPos] = useState(() => ({ left: x / cssZoomFactor(), top: y / cssZoomFactor(), up: false }));
  const [focus, setFocus] = useState(() => items.findIndex(isSelectable));
  const [kbd, setKbd] = useState(() => {
    try {
      return !!opener?.matches(':focus-visible');
    } catch {
      return false;
    }
  });

  // Keep inside the viewport.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const z = cssZoomFactor();
    const w = el.offsetWidth * z;
    const h = Math.min(el.offsetHeight * z, window.innerHeight - 12);
    const up = y + h > window.innerHeight - 6 && y - h >= 6;
    const left = Math.max(6, Math.min(x, window.innerWidth - w - 6));
    const top = up ? Math.max(6, y - h) : Math.max(6, Math.min(y, window.innerHeight - h - 6));
    setPos({ left: left / z, top: top / z, up });
  }, [x, y, items.length]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onBlur = () => onClose();
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onBlur);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onBlur);
    };
  }, [onClose]);

  useEffect(() => {
    const el = ref.current;
    if (el && opener) menuOpeners.set(el, opener);
    el?.focus();
    return () => {
      if (focusIsLost(el)) restoreFocus(opener);
    };
  }, [opener]);

  const selectable = items.map((it, i) => (isSelectable(it) ? i : -1)).filter((i) => i >= 0);
  const move = (dir: number) => {
    if (!selectable.length) return;
    const cur = selectable.indexOf(focus);
    const next = cur < 0 ? (dir > 0 ? 0 : selectable.length - 1) : (cur + dir + selectable.length) % selectable.length;
    setFocus(selectable[next]!);
  };
  const activate = (i: number) => {
    const it = items[i];
    if (!it || !isSelectable(it)) return;
    onClose();
    (it as Extract<MenuEntry, { onSelect(): void }>).onSelect();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setKbd(true);
      move(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      setKbd(true);
      setFocus((e.key === 'Home' ? selectable[0] : selectable[selectable.length - 1]) ?? -1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (focus >= 0) activate(focus);
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key.length === 1 && /\S/.test(e.key)) {
      setKbd(true);
      const k = e.key.toLowerCase();
      const start = selectable.indexOf(focus);
      for (let n = 1; n <= selectable.length; n++) {
        const i = selectable[(start + n) % selectable.length]!;
        const it = items[i] as { label: string };
        if (it.label.toLowerCase().startsWith(k)) {
          setFocus(i);
          break;
        }
      }
    }
  };

  const itemId = (i: number) => `${menuId}-i${i}`;
  return createPortal(
    <div
      ref={ref}
      className={`menu${pos.up ? ' menu-up' : ''}${kbd ? ' menu-kbd' : ''}`}
      role="menu"
      aria-label={label}
      aria-activedescendant={focus >= 0 && selectable.includes(focus) ? itemId(focus) : undefined}
      tabIndex={-1}
      style={{ left: pos.left, top: pos.top, position: 'fixed', minWidth }}
      onKeyDown={onKeyDown}
      onMouseMove={() => kbd && setKbd(false)}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((it, i) => {
        if (it.kind === 'sep') return <div key={`s${i}`} className="menu-sep" role="separator" />;
        if (it.kind === 'title' || it.kind === 'note')
          return (
            <div key={`t${i}`} className={`menu-${it.kind}`} role="presentation">
              {it.label}
            </div>
          );
        return (
          <button
            key={`i${i}`}
            id={itemId(i)}
            type="button"
            role={it.checked != null ? 'menuitemcheckbox' : 'menuitem'}
            aria-checked={it.checked != null ? it.checked : undefined}
            aria-disabled={it.disabled || undefined}
            className={`menu-item${focus === i ? ' focus' : ''}${it.danger ? ' danger' : ''}`}
            disabled={it.disabled}
            onMouseEnter={() => setFocus(i)}
            onClick={() => activate(i)}
            tabIndex={-1}
          >
            <span className="menu-icon" aria-hidden="true">
              {it.checked ? <Icon name="check" size={14} /> : null}
            </span>
            <span className="menu-label">
              {it.label}
              {it.desc ? <span className="menu-desc">{it.desc}</span> : null}
            </span>
            {it.shortcut ? <span className="menu-shortcut">{it.shortcut}</span> : null}
          </button>
        );
      })}
    </div>,
    document.body,
  );
}
