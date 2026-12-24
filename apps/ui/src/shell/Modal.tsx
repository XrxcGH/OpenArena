import { useEffect, useRef, type ReactNode } from 'react';
import { linkDown } from '../lib/link.js';
import { Callout } from './pageKit.js';

/** Open dialogs, the newest last. Only that one takes Esc and the focus: the sign-in opens over another dialog. */
const openDialogs: symbol[] = [];

/** A dialog with a sticky title and action row. Esc and the backdrop close it unless `busy`. */
export function Modal({ title, onClose, actions, children, busy = false, wide = false }: { title: string; onClose: () => void; actions: ReactNode; children: ReactNode; busy?: boolean; wide?: boolean }) {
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
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div ref={ref} className="modal modal-sticky" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} style={wide ? { width: 'min(880px, 94vw)' } : undefined}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="btn ghost modal-x" aria-label="Close" onClick={onClose} disabled={busy}>
            ×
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
