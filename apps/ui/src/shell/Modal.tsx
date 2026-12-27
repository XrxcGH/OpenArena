import { useEffect, useLayoutEffect, useRef, type KeyboardEvent as KeyPress, type ReactNode } from 'react';
import { linkDown } from '../lib/link.js';
import { cssZoomFactor } from '../lib/uiScale.js';
import { Icon } from './icons.js';
import { Callout } from './pageKit.js';
import { dropPress, moveClear, openingPress, useSettling } from './Settle.js';

/** Open dialogs, the newest last. Only that one takes Esc and the focus: the sign-in opens over another dialog. */
const openDialogs: symbol[] = [];

/** A held Enter or Space presses again and again: only the first press counts. */
const dropRepeat = (e: KeyPress) => e.repeat && (e.key === 'Enter' || e.key === ' ') && (e.target as Element).closest?.('button') && e.preventDefault();

/**
 * A dialog with a sticky title and action row. Esc and the backdrop close it unless `busy`. It takes no press right
 * after it opens, or after it asks something else, and its answers are never under the finger that opened it.
 */
export function Modal({ title, onClose, actions, children, busy = false, wide = false, asks = title }: { title: string; onClose: () => void; actions: ReactNode; children: ReactNode; busy?: boolean; wide?: boolean; /** Which question this is: a new one waits again. A dialog that only turns a page keeps one. */ asks?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const id = useRef(Symbol()).current;
  // The shell draws again every second, often with a new onClose. That must never move the focus, so the effect reads it here.
  const now = useRef({ busy, onClose });
  now.current = { busy, onClose };
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    openDialogs.push(id);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && openDialogs.at(-1) === id && !now.current.busy && !linkDown.get()) now.current.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      const top = openDialogs.at(-1) === id;
      openDialogs.splice(openDialogs.indexOf(id), 1);
      if (top) before?.focus?.();
    };
  }, [id]);
  // The first focus, and again after `busy`, which disables the button that had it.
  useEffect(() => {
    if (busy || openDialogs.at(-1) !== id || ref.current?.contains(document.activeElement)) return;
    const first = ref.current?.querySelector<HTMLElement>('input, select, textarea, button:not(.modal-x):not(.btn.stop):not([data-ack])');
    // In a list of choices the keyboard starts on the one that is picked.
    const picked = (first as HTMLInputElement | null)?.type === 'radio' ? ref.current?.querySelector<HTMLElement>('input[type="radio"]:checked') : null;
    (picked ?? first ?? ref.current)?.focus();
  }, [busy, id]);
  const settling = useSettling(asks);
  useLayoutEffect(() => {
    const box = ref.current;
    const press = openingPress();
    if (!box || !press) return;
    box.style.translate = '';
    const answers = [...box.querySelectorAll('.modal-actions button')].map((b) => b.getBoundingClientRect());
    const back = box.parentElement!;
    const top = back.getBoundingClientRect().top + (parseFloat(getComputedStyle(back).paddingTop) || 0) * cssZoomFactor();
    const dy = moveClear(press, answers, box.getBoundingClientRect(), { top, bottom: window.innerHeight - 8 });
    if (dy !== 0) box.style.translate = `0 ${dy / cssZoomFactor()}px`;
  }, [asks]);
  return (
    <div className="modal-backdrop" onClickCapture={(e) => settling(e) && dropPress(e)} onKeyDownCapture={dropRepeat} onMouseDown={(e) => e.target === e.currentTarget && !busy && !settling(e) && onClose()}>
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
