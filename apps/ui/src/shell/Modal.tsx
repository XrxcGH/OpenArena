import { useEffect, useLayoutEffect, useRef, type KeyboardEvent as KeyPress, type ReactNode } from 'react';
import { linkDown } from '../lib/link.js';
import { cssZoomFactor } from '../lib/uiScale.js';
import { Icon } from './icons.js';
import { Callout } from './pageKit.js';
import { SETTLE_MS, dropPress, moveClear, nearPress, openingPress, useSettling } from './Settle.js';

interface OpenDialog {
  /** Emergency: over every other dialog, also over one that opens later. */
  first: boolean;
  back: HTMLElement | null;
  /** Puts the keyboard in this dialog, where it was before if it can. */
  focus: () => void;
  /** What had the keyboard when it opened. */
  before: HTMLElement | null;
}

/** Open dialogs, the newest last. Only the top one takes Esc and the focus: the sign-in opens over another dialog. */
const openDialogs: OpenDialog[] = [];
const topDialog = () => openDialogs.find((d) => d.first) ?? openDialogs.at(-1);

/** While Emergency is open, nothing in the page or in another dialog takes a press or the keyboard. The bar with Stop All does. */
function coverRest(): void {
  const back = openDialogs.find((d) => d.first)?.back;
  for (const el of document.querySelectorAll<HTMLElement>('.page-wrap, .nav, .modal-backdrop')) {
    if (back && el !== back) el.setAttribute('inert', '');
    else el.removeAttribute('inert');
  }
}

/** The Esc press that closed a dialog. The page draws again before the next listener hears it, and the dialog under it is the top one then. */
let escUsed: KeyboardEvent | null = null;

/** When Emergency last closed. The dialog under it waits then too: the second half of a double tap on an answer of Emergency lands on it. */
let uncovered = -SETTLE_MS;

/** A held Enter or Space presses again and again: only the first press counts. */
const dropRepeat = (e: KeyPress) => e.repeat && (e.key === 'Enter' || e.key === ' ') && (e.target as Element).closest?.('button') && e.preventDefault();

/**
 * A dialog with a sticky title and action row. Esc and the backdrop close it unless `busy`. It takes no press right
 * after it opens, or after it asks something else, and its answers are never under the finger that opened it.
 */
export function Modal({ title, onClose, actions, children, busy = false, wide = false, first = false, quick = false, asks = title }: { title: string; onClose: () => void; actions: ReactNode; children: ReactNode; busy?: boolean; wide?: boolean; /** Only for Emergency: it stands over every other dialog. */ first?: boolean; /** Only for raising an emergency: a press beside the one that opened it counts at once. A double tap stays in one place. */ quick?: boolean; /** Which question this is: a new one waits again. A dialog that only turns a page keeps one. */ asks?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  // The shell draws again every second, often with a new onClose. That must never move the focus, so the effect reads it here.
  const now = useRef({ busy, onClose });
  now.current = { busy, onClose };
  const last = useRef<HTMLElement | null>(null);
  const me = useRef<OpenDialog>({ first, back: null, before: null, focus: () => {} }).current;
  me.focus = () => {
    const box = ref.current;
    if (!box) return;
    if (last.current && box.contains(last.current)) last.current.focus();
    if (box.contains(document.activeElement)) return;
    const start = box.querySelector<HTMLElement>('input, select, textarea, button:not(.modal-x):not(.btn.stop):not([data-ack])');
    // In a list of choices the keyboard starts on the one that is picked.
    const picked = (start as HTMLInputElement | null)?.type === 'radio' ? box.querySelector<HTMLElement>('input[type="radio"]:checked') : null;
    (picked ?? start ?? box).focus();
  };
  useEffect(() => {
    const back = ref.current?.parentElement ?? null;
    me.back = back;
    me.before = document.activeElement as HTMLElement | null;
    openDialogs.push(me);
    // One that opens under Emergency and takes the keyboard by itself gives it back.
    const took = topDialog() !== me && back?.contains(document.activeElement);
    coverRest();
    if (took) topDialog()?.focus();
    const onKey = (e: KeyboardEvent) => {
      // Behind a lost link only Emergency still shows, on a second desk.
      if (e.key !== 'Escape' || e.repeat || e === escUsed || topDialog() !== me || now.current.busy || (linkDown.get() && !me.first)) return;
      escUsed = e;
      now.current.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      const top = topDialog() === me;
      openDialogs.splice(openDialogs.indexOf(me), 1);
      coverRest();
      // A dialog over this one opened from a button in it: that button is gone now.
      for (const d of openDialogs) if (back?.contains(d.before)) d.before = me.before;
      if (!top) return;
      if (me.first) uncovered = performance.now();
      const under = topDialog();
      if (under && !under.back?.contains(me.before)) under.focus();
      else me.before?.focus?.();
    };
  }, [me]);
  // The page can come back, or change to another one, while Emergency is open.
  useEffect(() => {
    if (first) coverRest();
  });
  // The first focus, and again after `busy`, which disables the button that had it.
  useEffect(() => {
    if (!busy && topDialog() === me && !ref.current?.contains(document.activeElement)) me.focus();
  }, [busy, me]);
  const fresh = useSettling(asks);
  /** Where the finger was when this question came up. */
  const opened = useRef<{ x: number; y: number } | null>(null);
  const settling = (e: { timeStamp: number; detail: number; clientX: number; clientY: number }) => (fresh(e) && !(quick && !(e.detail > 0 && nearPress(opened.current, e)))) || (!first && e.timeStamp - uncovered < SETTLE_MS);
  useLayoutEffect(() => {
    const box = ref.current;
    const press = openingPress();
    opened.current = press;
    if (!box || !press) return;
    box.style.translate = '';
    const answers = [...box.querySelectorAll('.modal-actions button')].map((b) => b.getBoundingClientRect());
    const back = box.parentElement!;
    const top = back.getBoundingClientRect().top + (parseFloat(getComputedStyle(back).paddingTop) || 0) * cssZoomFactor();
    const dy = moveClear(press, answers, box.getBoundingClientRect(), { top, bottom: window.innerHeight - 8 });
    if (dy !== 0) box.style.translate = `0 ${dy / cssZoomFactor()}px`;
  }, [asks]);
  return (
    <div className={`modal-backdrop${first ? ' first' : ''}`} onFocusCapture={(e) => (last.current = e.target as HTMLElement)} onClickCapture={(e) => settling(e) && dropPress(e)} onKeyDownCapture={dropRepeat} onMouseDown={(e) => e.target === e.currentTarget && !busy && !settling(e) && onClose()}>
      <div ref={ref} className="modal modal-sticky" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} style={wide ? { width: 'min(880px, 94vw)' } : undefined}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="btn ghost modal-x" aria-label="Close" onClick={onClose} disabled={busy}>
            <Icon name="x" size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        <div className="modal-actions">{actions}</div>
      </div>
    </div>
  );
}

/** Problems from a refusal, as a list the person can work through. */
export function Problems({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  // One problem needs no list mark.
  if (items.length === 1)
    return (
      <Callout kind="err" role="alert">
        <p>{items[0]}</p>
      </Callout>
    );
  return (
    <Callout kind="err" role="alert" className="problems">
      <ul>
        {items.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
    </Callout>
  );
}
