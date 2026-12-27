/**
 * Toasts. notify(text, kind) from anywhere; <ToastHost/> sits once in the
 * shell as a lane between the page and the status bar, so a toast never covers
 * content. At most 4 show (2 in a window under 720 px high). 5 s by default,
 * 12 s for errors; the countdown pauses while the pointer or the focus is on a
 * toast, and Escape closes the focused toast.
 * Ported from Kinetic (Apache-2.0, Copyright 2026 Eric Dean). Values follow the Groundwork brand.
 */

import { useEffect, useRef, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { restoreFocus } from '../lib/focus.js';
import { createStore, useStore } from '../lib/store.js';
import { cssZoomFactor } from '../lib/uiScale.js';
import { Icon } from './icons.js';

export type ToastKind = 'info' | 'ok' | 'warn' | 'err';

export interface Toast {
  id: number;
  leaving?: boolean;
  kind: ToastKind;
  text: string;
  action?: ToastAction | undefined;
}

export interface ToastAction {
  label: string;
  onSelect: () => void;
}

const toastStore = createStore<Toast[]>([]);
let nextId = 1;

export const DEFAULT_MS = 5000;
export const ERROR_MS = 12000;

interface Timer {
  remaining: number;
  started: number;
  handle?: ReturnType<typeof setTimeout> | undefined;
  hovered: boolean;
  focused: boolean;
}
const timers = new Map<number, Timer>();

function startTimer(id: number): void {
  const t = timers.get(id);
  if (!t || t.handle != null || t.hovered || t.focused) return;
  t.started = performance.now();
  t.handle = setTimeout(() => {
    t.handle = undefined;
    dismissToast(id);
  }, Math.max(0, t.remaining));
}

function stopTimer(id: number): void {
  const t = timers.get(id);
  if (!t || t.handle == null) return;
  clearTimeout(t.handle);
  t.handle = undefined;
  // Never vanish right after the pointer leaves.
  t.remaining = Math.max(1500, t.remaining - (performance.now() - t.started));
}

function dropTimer(id: number): void {
  const t = timers.get(id);
  if (t?.handle != null) clearTimeout(t.handle);
  timers.delete(id);
}

function maxToasts(): number {
  return typeof window !== 'undefined' && window.innerHeight / cssZoomFactor() < 720 ? 2 : 4;
}

export function notify(text: string, kind: ToastKind = 'info', timeoutMs?: number, action?: ToastAction): number {
  const id = nextId++;
  toastStore.set((list) => {
    const kept = list.filter((t) => !t.leaving);
    while (kept.length >= maxToasts()) kept.shift();
    for (const t of list) if (!kept.includes(t)) dropTimer(t.id);
    return [...kept, { id, kind, text, action }];
  });
  const timeout = timeoutMs ?? (kind === 'err' ? ERROR_MS : DEFAULT_MS);
  if (timeout > 0) {
    timers.set(id, { remaining: timeout, started: 0, hovered: false, focused: false });
    startTimer(id);
  }
  return id;
}

export function dismissToast(id: number): void {
  dropTimer(id);
  toastStore.set((list) => list.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
  setTimeout(() => toastStore.set((list) => list.filter((t) => t.id !== id)), 200);
}

const TOAST_ICON: Record<ToastKind, string> = { info: 'info', ok: 'check', warn: 'alert', err: 'x' };
const TOAST_WORD: Record<ToastKind, string> = { info: 'Note', ok: 'Done', warn: 'Warning', err: 'Error' };

export function ToastHost() {
  const toasts = useStore(toastStore);
  const cameFrom = useRef<HTMLElement | null>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const laneRef = useRef<HTMLDivElement>(null);
  const open = toasts.some((t) => !t.leaving);

  const setPaused = (id: number, key: 'hovered' | 'focused', on: boolean) => {
    const t = timers.get(id);
    if (!t) return;
    t[key] = on;
    if (on) stopTimer(id);
    else startTimer(id);
  };

  const close = (id: number, el: HTMLElement | null) => {
    const hadFocus = !!el && el.contains(document.activeElement);
    dismissToast(id);
    if (hadFocus) {
      const back = cameFrom.current;
      cameFrom.current = null;
      restoreFocus(back);
    }
  };

  // While the lane is open, dialogs keep clear of it (--toast-clear, used by .modal-backdrop).
  useEffect(() => {
    const root = document.documentElement;
    const lane = laneRef.current;
    const stack = stackRef.current;
    if (!open || !lane || !stack) {
      root.style.removeProperty('--toast-clear');
      return;
    }
    const update = () => {
      const below = Math.max(0, window.innerHeight / cssZoomFactor() - lane.getBoundingClientRect().bottom / cssZoomFactor());
      root.style.setProperty('--toast-clear', `${Math.ceil(below + stack.offsetHeight)}px`);
    };
    update();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    ro?.observe(stack);
    ro?.observe(lane);
    window.addEventListener('resize', update);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', update);
      root.style.removeProperty('--toast-clear');
    };
  }, [open]);

  return (
    <div ref={laneRef} className={`toast-lane${open ? ' open' : ''}`}>
      <div className="toast-lane-clip">
        <div
          ref={stackRef}
          className="toast-stack"
          role="status"
          aria-live="polite"
          onFocus={(e) => {
            const from = e.relatedTarget as HTMLElement | null;
            if (!from || !stackRef.current?.contains(from)) cameFrom.current = from instanceof HTMLElement ? from : null;
          }}
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`toast${t.kind === 'info' ? '' : ` ${t.kind}`}${t.leaving ? ' leaving' : ''}`}
              onMouseEnter={() => setPaused(t.id, 'hovered', true)}
              onMouseLeave={() => setPaused(t.id, 'hovered', false)}
              onFocus={() => setPaused(t.id, 'focused', true)}
              onBlur={(e: ReactFocusEvent<HTMLDivElement>) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPaused(t.id, 'focused', false);
              }}
              onKeyDown={(e: ReactKeyboardEvent<HTMLDivElement>) => {
                if (e.key !== 'Escape') return;
                e.stopPropagation();
                close(t.id, e.currentTarget);
              }}
            >
              <span className="toast-icon" aria-hidden="true">
                <Icon name={TOAST_ICON[t.kind]} size={14} />
              </span>
              <div className="toast-body">
                <span className="sr-only">{TOAST_WORD[t.kind]}: </span>
                {t.text}
              </div>
              {t.action ? (
                <button type="button" className="btn small" onClick={t.action.onSelect}>
                  {t.action.label}
                </button>
              ) : null}
              <button type="button" className="toast-close" onClick={(e) => close(t.id, e.currentTarget.closest('.toast'))} title="Close (Esc)" aria-label="Close this message">
                <Icon name="x" size={14} />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
